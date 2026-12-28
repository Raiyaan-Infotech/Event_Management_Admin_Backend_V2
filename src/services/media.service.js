const { S3Client, PutObjectCommand, DeleteObjectCommand, ListObjectsV2Command, DeleteObjectsCommand, CopyObjectCommand } = require('@aws-sdk/client-s3');
const { CloudFrontClient, CreateInvalidationCommand } = require('@aws-sdk/client-cloudfront');
const path = require('path');
const fs = require('fs');
const axios = require('axios');
const { Sequelize, Setting, Decoration, FrameStyle, EventTemplate } = require('../models');
const { Op } = Sequelize;
const logger = require('../utils/logger');
const ApiError = require('../utils/apiError');
const { uploadPath } = require('../utils/uploadPath');

/**
 * What a caller may see of a storage failure. Storage errors name the bucket, the key, the host or
 * a path on this server, so the detail goes to the log only and the caller gets [message].
 * An ApiError was written for the caller, so it keeps its own status and text.
 */
const storageError = (error, message) => {
  logger.logError(error);
  return error instanceof ApiError ? error : ApiError.internal(message);
};

let sharp;
try {
  sharp = require('sharp');
} catch {
  sharp = null;
}

const COMPRESSIBLE_MIMES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

/**
 * Invalidate a specific path in CloudFront (best-effort, non-blocking)
 */
const invalidateCDN = async (config, key) => {
  const distributionId = config.aws_cloudfront_distribution_id;
  if (!distributionId) return;

  try {
    const cf = new CloudFrontClient({
      region: 'us-east-1',
      credentials: {
        accessKeyId: config.aws_access_key || process.env.AWS_ACCESS_KEY_ID || '',
        secretAccessKey: config.aws_secret_key || process.env.AWS_SECRET_ACCESS_KEY || '',
      },
    });

    await cf.send(new CreateInvalidationCommand({
      DistributionId: distributionId,
      InvalidationBatch: {
        CallerReference: Date.now().toString(),
        Paths: { Quantity: 1, Items: [`/${key.replace(/^\//, '')}`] },
      },
    }));

    logger.info(`[CDN_INVALIDATE] Invalidated /${key}`);
  } catch (err) {
    logger.logError(err);
  }
};

/**
 * Get optimize settings from database
 */
const getOptimizeSettings = async () => {
  const settings = await Setting.findAll({
    where: { group: 'optimize', is_active: true },
    attributes: ['key', 'value'],
  });
  const config = {};
  settings.forEach(s => { config[s.key] = s.value; });
  return config;
};

/**
 * Compress image buffer using sharp if enabled
 */
const maybeCompressImage = async (file) => {
  if (!sharp || !COMPRESSIBLE_MIMES.includes(file.mimetype)) {
    return file;
  }
  try {
    const optimizeConfig = await getOptimizeSettings();
    const compressionEnabled = optimizeConfig['optimize.image_compression'] === '1';
    if (!compressionEnabled) return file;

    const quality = Math.min(100, Math.max(1, parseInt(optimizeConfig['optimize.image_quality'] || '80')));
    let compressed;

    if (file.mimetype === 'image/png') {
      compressed = await sharp(file.buffer).png({ quality }).toBuffer();
    } else if (file.mimetype === 'image/webp') {
      compressed = await sharp(file.buffer).webp({ quality }).toBuffer();
    } else {
      // jpeg, gif → convert to jpeg
      compressed = await sharp(file.buffer).jpeg({ quality }).toBuffer();
    }

    return { ...file, buffer: compressed, size: compressed.length };
  } catch (err) {
    logger.logError(err);
    return file; // fallback to original on error
  }
};

/**
 * Get media settings from database
 */
const getMediaSettings = async (companyId = 1) => {
  const settings = await Setting.findAll({
    where: { group: 'media', is_active: 1, company_id: companyId },
    attributes: ['key', 'value'],
  });

  const config = {};
  settings.forEach(s => {
    config[s.key] = s.value;
  });

  return config;
};

/**
 * Create S3 client based on driver settings
 */
const createS3Client = (config) => {
  const clientConfig = {
    region: config.aws_region || 'us-east-1',
    credentials: {
      accessKeyId: config.aws_access_key || process.env.AWS_ACCESS_KEY_ID || '',
      secretAccessKey: config.aws_secret_key || process.env.AWS_SECRET_ACCESS_KEY || '',
    },
  };

  // Custom endpoint for non-AWS S3-compatible services
  if (config.aws_endpoint) {
    clientConfig.endpoint = config.aws_endpoint;
  }

  // Path style for some providers
  if (config.use_path_style_endpoint === 'yes') {
    clientConfig.forcePathStyle = true;
  }

  // Driver-specific endpoint defaults
  switch (config.driver) {
    case 'cloudflare':
      if (!config.aws_endpoint) {
        clientConfig.endpoint = `https://${config.aws_account_id || ''}.r2.cloudflarestorage.com`;
      }
      break;
    case 'digitalocean':
      if (!config.aws_endpoint) {
        clientConfig.endpoint = `https://${config.aws_region || 'nyc3'}.digitaloceanspaces.com`;
      }
      break;
    case 'wasabi':
      if (!config.aws_endpoint) {
        clientConfig.endpoint = `https://s3.${config.aws_region || 'us-east-1'}.wasabisys.com`;
      }
      break;
    case 'backblaze':
      if (!config.aws_endpoint) {
        clientConfig.endpoint = `https://s3.${config.aws_region || 'us-west-004'}.backblazeb2.com`;
      }
      break;
    case 'bunnycdn':
      if (!config.aws_endpoint) {
        clientConfig.endpoint = `https://storage.bunnycdn.com`;
      }
      break;
  }

  return new S3Client(clientConfig);
};

/**
 * Generate unique filename
 */
const generateFilename = (originalName) => {
  const ext = path.extname(originalName);
  const name = path.basename(originalName, ext)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '-')
    .replace(/-+/g, '-');
  const timestamp = Date.now();
  const random = Math.random().toString(36).substring(2, 8);
  return `${name}-${timestamp}-${random}${ext}`;
};

const isDataUri = (value) => typeof value === 'string' && /^data:[^;]+;base64,/.test(value);

const dataUriToFile = (value, originalName = 'upload') => {
  const match = String(value || '').match(/^data:([^;]+);base64,(.+)$/);
  if (!match) return null;

  const mimetype = match[1];
  const buffer = Buffer.from(match[2], 'base64');
  const ext = mimetype.split('/')[1]?.replace('jpeg', 'jpg') || 'bin';

  return {
    buffer,
    mimetype,
    size: buffer.length,
    originalname: `${originalName}.${ext}`,
  };
};

/**
 * Upload file to configured storage
 */
const upload = async (file, options = {}, companyId = 1) => {
  bustList();
  if (options.customPath) uploadPath(options.customPath);
  try {
    // Apply image compression if enabled
    file = await maybeCompressImage(file);

    const config = await getMediaSettings(companyId);
    const driver = config.driver || 'local';
    const folder = options.folder || 'uploads';

    if (options.customPath) {
      // Crop / replace flow: upload under a NEW unique filename so the resulting
      // URL has never been seen by CloudFront (or any CDN).  This guarantees the
      // fresh cropped image is served immediately — no invalidation delay needed.
      // Then delete the old file so no stale version lingers in storage.
      const oldRelPath = options.customPath;
      const dir = path.dirname(oldRelPath);
      const newFilename = generateFilename(path.basename(oldRelPath));
      const newPath = (dir && dir !== '.') ? `${dir}/${newFilename}` : newFilename;

      let result;
      if (driver === 'local') {
        result = await uploadLocal(file, newPath);
        const oldFullPath = uploadPath(oldRelPath);
        if (fs.existsSync(oldFullPath)) fs.unlinkSync(oldFullPath);
      } else {
        result = await uploadS3(file, newPath, config, false);
        // Best-effort delete of old S3 object — don't fail the whole request if delete fails
        try { await deleteFile(oldRelPath, companyId); } catch (e) { logger.logError(e); }
      }
      return result;
    }

    const filename = generateFilename(file.originalname);
    const filePath = `${folder}/${filename}`;

    if (driver === 'local') {
      return await uploadLocal(file, filePath);
    }

    return await uploadS3(file, filePath, config, false);
  } catch (error) {
    throw storageError(error, 'The file could not be uploaded. Please try again.');
  }
};

const uploadDataUri = async (value, options = {}, companyId = 1) => {
  if (!isDataUri(value)) return value || null;
  const file = dataUriToFile(value, options.originalName || 'upload');
  if (!file) return null;
  const result = await upload(file, options, companyId);
  return result.url;
};

const uploadDataUriFields = async (data, fields = [], options = {}, companyId = 1) => {
  const next = { ...data };
  for (const field of fields) {
    if (isDataUri(next[field])) {
      next[field] = await uploadDataUri(next[field], {
        ...options,
        originalName: options.originalName || field,
      }, companyId);
    }
  }
  return next;
};

const uploadDataUriArray = async (values = [], options = {}, companyId = 1) => {
  const rows = Array.isArray(values) ? values : [];
  const uploaded = [];
  for (let index = 0; index < rows.length; index += 1) {
    uploaded.push(await uploadDataUri(rows[index], {
      ...options,
      originalName: `${options.originalName || 'image'}-${index + 1}`,
    }, companyId));
  }
  return uploaded;
};

const uploadDataUrisInHtml = async (html = '', options = {}, companyId = 1) => {
  if (typeof html !== 'string' || !html.includes('data:')) return html;

  const regex = /src=(["'])(data:[^"']+;base64,[^"']+)\1/g;
  let result = html;
  const matches = [...html.matchAll(regex)];

  for (let index = 0; index < matches.length; index += 1) {
    const [fullMatch, quote, dataUri] = matches[index];
    const url = await uploadDataUri(dataUri, {
      ...options,
      originalName: `${options.originalName || 'embedded'}-${index + 1}`,
    }, companyId);
    if (url) {
      result = result.replace(fullMatch, `src=${quote}${url}${quote}`);
    }
  }

  return result;
};

/**
 * Upload to local filesystem
 */
const uploadLocal = async (file, filePath) => {
  const uploadDir = path.dirname(uploadPath(filePath));

  // Create directory if it doesn't exist
  if (!fs.existsSync(uploadDir)) {
    fs.mkdirSync(uploadDir, { recursive: true });
  }

  const fullPath = path.join(uploadDir, path.basename(filePath));
  fs.writeFileSync(fullPath, file.buffer);

  // Build absolute URL so the frontend can display it directly without
  // relying on a proxy rewrite. Falls back to relative path if APP_URL not set.
  const appUrl = (process.env.APP_URL || '').replace(/\/+$/, '');
  const url = appUrl ? `${appUrl}/uploads/${filePath}` : `/uploads/${filePath}`;

  return {
    url,
    path: filePath,
    filename: path.basename(filePath),
    size: file.size,
    mimetype: file.mimetype,
    driver: 'local',
  };
};

/**
 * Upload to S3-compatible storage
 */
const uploadS3 = async (file, filePath, config, isOverwrite = false) => {
  const s3Client = createS3Client(config);
  const bucket = config.aws_bucket;

  if (!bucket) {
    throw ApiError.badRequest('Storage bucket is not configured');
  }

  // Prepend custom path if set and only if filePath doesn't already start with it
  let key = filePath;
  if (config.custom_s3_path) {
    const s3Prefix = config.custom_s3_path.replace(/\/+$/, '');
    if (!key.startsWith(`${s3Prefix}/`)) {
      key = `${s3Prefix}/${key}`;
    }
  }

  const command = new PutObjectCommand({
    Bucket: bucket,
    Key: key,
    Body: file.buffer,
    ContentType: file.mimetype,
    CacheControl: 'no-cache, no-store, must-revalidate',
  });

  await s3Client.send(command);

  // If overwriting an existing file, invalidate the CDN cache so it serves fresh content
  if (isOverwrite) {
    await invalidateCDN(config, key);
  }

  // Build the public URL
  let url;
  if (config.aws_url) {
    url = `${config.aws_url.replace(/\/+$/, '')}/${key}`;
  } else {
    url = `https://${bucket}.s3.${config.aws_region || 'us-east-1'}.amazonaws.com/${key}`;
  }

  return {
    url,
    path: key,
    filename: path.basename(filePath),
    size: file.size,
    mimetype: file.mimetype,
    driver: config.driver,
    updated_at: new Date().toISOString(),
  };
};

/**
 * Delete file from storage
 */
const deleteFile = async (filePath, companyId = 1) => {
  bustList();
  uploadPath(filePath); // refuses a path outside the uploads folder
  try {
    const config = await getMediaSettings(companyId);
    const driver = config.driver || 'local';

    if (driver === 'local') {
      const fullPath = uploadPath(filePath);
      if (fs.existsSync(fullPath)) {
        fs.unlinkSync(fullPath);
      }
      return true;
    }

    // S3-compatible delete
    const s3Client = createS3Client(config);
    const key = config.custom_s3_path
      ? `${config.custom_s3_path.replace(/\/+$/, '')}/${filePath}`
      : filePath;

    const command = new DeleteObjectCommand({
      Bucket: config.aws_bucket,
      Key: key,
    });

    await s3Client.send(command);
    return true;
  } catch (error) {
    throw storageError(error, 'The file could not be deleted. Please try again.');
  }
};

/**
 * The S3 key inside a URL `uploadS3` built, or null when the URL does not start
 * with exactly one of the bases it uses (aws_url, else the bucket's S3 URL).
 * Pure — exported for tests.
 */
const s3KeyFromUrl = (url, config = {}) => {
  if (!url || typeof url !== 'string') return null;
  const bases = [
    config.aws_url && `${config.aws_url.replace(/\/+$/, '')}/`,
    config.aws_bucket && `https://${config.aws_bucket}.s3.${config.aws_region || 'us-east-1'}.amazonaws.com/`,
  ].filter(Boolean);
  const base = bases.find((b) => url.startsWith(b));
  if (!base) return null;
  try {
    const key = decodeURIComponent(url.slice(base.length).split('?')[0]);
    return key && !key.includes('..') ? key : null;
  } catch (_) {
    return null;
  }
};

/**
 * Delete a file by the URL `upload()` returned for it.
 *
 * `deleteFile` wants a storage path; callers mostly hold the URL. Passing the
 * URL to `deleteFile` deleted a key that never existed (S3 says OK) and left
 * every "deleted" gallery photo public. This maps the URL back to its key ONLY
 * when it starts with exactly the base `upload()` builds — aws_url, else the
 * bucket's S3 URL, or /uploads/ for the local driver — so it can never guess
 * at somebody else's object. Anything else is left alone and reported false.
 * Never throws.
 */
const deleteByUrl = async (url, companyId = 1) => {
  bustList();
  try {
    if (!url || typeof url !== 'string') return false;
    const config = await getMediaSettings(companyId);
    const driver = config.driver || 'local';

    if (driver === 'local') {
      const m = url.match(/\/uploads\/(.+)$/);
      if (!m) return false;
      const rel = decodeURIComponent(m[1].split('?')[0]);
      if (rel.includes('..')) return false;
      const fullPath = uploadPath(rel);
      if (fs.existsSync(fullPath)) fs.unlinkSync(fullPath);
      return true;
    }

    const key = s3KeyFromUrl(url, config);
    if (!key) return false;

    // The key already carries custom_s3_path (upload put it there) — delete
    // it as-is rather than through deleteFile, which would prefix it again.
    await createS3Client(config).send(new DeleteObjectCommand({ Bucket: config.aws_bucket, Key: key }));
    return true;
  } catch (error) {
    logger.logError(error);
    return false;
  }
};

/**
 * Upload multiple files
 */
const uploadMultiple = async (files, options = {}, companyId = 1) => {
  const results = [];
  for (const file of files) {
    const result = await upload(file, options, companyId);
    results.push(result);
  }
  return results;
};

/**
 * List files and folders in a directory
 * folder param = '' means root
 */
// Media Files list cache (performance, 2026-12-04): listing S3 took ~660 ms on every open.
// 30 s per company + folder; any upload / delete / rename / move / copy / new folder on this
// server copy clears it. The other PM2 copy may show the old list for up to 30 s.
const LIST_TTL_MS = 30 * 1000;
const listCache = new Map();
const bustList = () => listCache.clear();

const listFiles = async (folder = '', companyId = 1) => {
  try {
    const key = `${companyId}:${folder}`;
    const hit = listCache.get(key);
    if (hit && Date.now() - hit.at < LIST_TTL_MS) return hit.data;
    const config = await getMediaSettings(companyId);
    const driver = config.driver || 'local';

    const data = driver === 'local' ? listFilesLocal(folder) : await listFilesS3(folder, config);
    listCache.set(key, { at: Date.now(), data });
    return data;
  } catch (error) {
    throw storageError(error, 'The files could not be loaded. Please try again.');
  }
};

const listFilesLocal = (folder) => {
  const dir = uploadPath(folder, { allowRoot: true });

  if (!fs.existsSync(dir)) {
    return { folders: [], files: [], path: folder };
  }

  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const folders = [];
  const files = [];

  const appUrl = (process.env.APP_URL || '').replace(/\/+$/, '');

  entries.forEach(entry => {
    const relPath = folder ? `${folder}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      folders.push({ name: entry.name, path: relPath, type: 'folder' });
    } else {
      const fullPath = path.join(dir, entry.name);
      const stat = fs.statSync(fullPath);
      const ext = path.extname(entry.name).toLowerCase().slice(1);
      const mimeMap = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', jfif: 'image/jpeg', pdf: 'application/pdf', mp4: 'video/mp4', webm: 'video/webm', mp3: 'audio/mpeg', wav: 'audio/wav' };
      files.push({
        name: entry.name,
        path: relPath,
        url: appUrl ? `${appUrl}/uploads/${relPath}` : `/uploads/${relPath}`,
        size: stat.size,
        mimetype: mimeMap[ext] || 'application/octet-stream',
        type: 'file',
        created_at: stat.birthtime.toISOString(),
        updated_at: stat.mtime.toISOString(),
      });
    }
  });

  return { folders, files, path: folder, driver: 'local' };
};

const listFilesS3 = async (folder, config) => {
  const s3Client = createS3Client(config);
  const bucket = config.aws_bucket;
  if (!bucket) throw ApiError.badRequest('Storage bucket is not configured');

  const prefix = config.custom_s3_path
    ? folder ? `${config.custom_s3_path}/${folder}/` : `${config.custom_s3_path}/`
    : folder ? `${folder}/` : '';

  const command = new ListObjectsV2Command({
    Bucket: bucket,
    Prefix: prefix,
    Delimiter: '/',
  });

  const response = await s3Client.send(command);

  const baseUrl = config.aws_url
    ? config.aws_url.replace(/\/+$/, '')
    : `https://${bucket}.s3.${config.aws_region || 'us-east-1'}.amazonaws.com`;

  const folders = (response.CommonPrefixes || []).map(cp => {
    const fullPrefix = cp.Prefix;
    const name = fullPrefix.replace(prefix, '').replace(/\/$/, '');
    const relPath = folder ? `${folder}/${name}` : name;
    return { name, path: relPath, type: 'folder' };
  });

  const files = (response.Contents || []).filter(obj => {
    // Skip the "folder" marker objects (they end with /)
    return !obj.Key.endsWith('/');
  }).map(obj => {
    const name = path.basename(obj.Key);
    const ext = path.extname(name).toLowerCase().slice(1);
    const mimeMap = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', jfif: 'image/jpeg', pdf: 'application/pdf', mp4: 'video/mp4', webm: 'video/webm', mp3: 'audio/mpeg', wav: 'audio/wav' };
    const relKey = config.custom_s3_path ? obj.Key.replace(`${config.custom_s3_path}/`, '') : obj.Key;
    return {
      name,
      path: relKey,
      url: `${baseUrl}/${obj.Key}`,
      size: obj.Size,
      mimetype: mimeMap[ext] || 'application/octet-stream',
      type: 'file',
      created_at: obj.LastModified?.toISOString(),
      updated_at: obj.LastModified?.toISOString(),
    };
  });

  return { folders, files, path: folder, driver: config.driver };
};

/**
 * Create a folder
 */
const createFolder = async (folder, companyId = 1) => {
  bustList();
  try {
    const config = await getMediaSettings(companyId);
    const driver = config.driver || 'local';

    if (driver === 'local') {
      const dir = uploadPath(folder);
      fs.mkdirSync(dir, { recursive: true });
      return { path: folder, name: path.basename(folder) };
    }

    // S3: create a zero-byte marker object with trailing slash
    const s3Client = createS3Client(config);
    const key = config.custom_s3_path ? `${config.custom_s3_path}/${folder}/` : `${folder}/`;
    await s3Client.send(new PutObjectCommand({
      Bucket: config.aws_bucket,
      Key: key,
      Body: Buffer.alloc(0),
    }));
    return { path: folder, name: path.basename(folder) };
  } catch (error) {
    throw storageError(error, 'The folder could not be created. Please try again.');
  }
};

/**
 * Copy file (Local or S3)
 */
const copyFile = async (sourcePath, targetFolder, newName, companyId = 1) => {
  bustList();
  uploadPath(sourcePath);
  uploadPath(`${targetFolder || ''}/${newName}`);
  try {
    const config = await getMediaSettings(companyId);
    const driver = config.driver || 'local';

    // Normalize paths
    let cleanSource = sourcePath.replace(/^\//, ''); // e.g. "folder/file.jpg"
    let cleanFolder = targetFolder ? targetFolder.replace(/^\/|\/$/g, '') : '';

    // Build relative target path: "folder/newName" or just "newName"
    const targetPath = cleanFolder ? `${cleanFolder}/${newName}` : newName;

    if (driver === 'local') {
      const srcFile = uploadPath(cleanSource);
      // Only do path.join if targetPath isn't somehow resolving weirdly
      const destFile = uploadPath(targetPath);

      if (!fs.existsSync(srcFile)) throw ApiError.notFound('That file no longer exists.');

      const destDir = path.dirname(destFile);
      if (!fs.existsSync(destDir)) fs.mkdirSync(destDir, { recursive: true });

      fs.copyFileSync(srcFile, destFile);

      return { path: targetPath, name: newName, url: `/uploads/${targetPath}` };
    } else {
      // S3
      const s3Client = createS3Client(config);
      const srcKey = config.custom_s3_path ? `${config.custom_s3_path}/${cleanSource}` : cleanSource;
      const tgtKey = config.custom_s3_path ? `${config.custom_s3_path}/${targetPath}` : targetPath;

      await s3Client.send(new CopyObjectCommand({
        Bucket: config.aws_bucket,
        CopySource: encodeURI(`${config.aws_bucket}/${srcKey}`),
        Key: tgtKey
      }));

      const baseUrl = config.aws_url || `https://${config.aws_bucket}.s3.${config.aws_region || 'us-east-1'}.amazonaws.com`;
      return { path: targetPath, name: newName, url: `${baseUrl}/${tgtKey}` };
    }
  } catch (error) {
    throw storageError(error, 'The file could not be copied. Please try again.');
  }
};

/**
 * Move file (Local or S3)
 */
const moveFile = async (sourcePath, targetFolder, companyId = 1) => {
  bustList();
  uploadPath(sourcePath);
  try {
    const fileName = path.basename(sourcePath);
    const result = await copyFile(sourcePath, targetFolder, fileName, companyId);
    await deleteFile(sourcePath, companyId);
    return result;
  } catch (error) {
    throw storageError(error, 'The file could not be moved. Please try again.');
  }
};

/**
 * Rename file or folder (Local or S3)
 */
const renameFile = async (pathStr, newName, companyId = 1) => {
  bustList();
  uploadPath(pathStr);
  try {
    const targetFolder = path.dirname(pathStr) === '.' ? 'uploads' : path.dirname(pathStr);
    const result = await copyFile(pathStr, targetFolder === 'uploads' ? '' : targetFolder, newName, companyId);
    await deleteFile(pathStr, companyId);
    return result;
  } catch (error) {
    throw storageError(error, 'The file could not be renamed. Please try again.');
  }
};

/**
 * Hosts the server must never be talked into fetching. Same list as the
 * decoration/frame-style recolour SSRF guards — kept local rather than
 * imported, since none of those services are meant to depend on each other.
 */
const isInternalHost = (hostname) => {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');

  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal')) return true;
  if (host === '::1' || host === '::' || host.startsWith('fc') || host.startsWith('fd')) return true;

  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!v4) return false;

  const [a, b] = v4.slice(1).map(Number);
  return (
    a === 0 || a === 127 || a === 10
    || (a === 169 && b === 254)          // link-local — the metadata endpoint
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
  );
};

/**
 * Whether `url` is already sitting in a `file_url` / `background_image`
 * column somewhere this proxy is allowed to read from.
 *
 * Only the tables the PNG-export feature actually draws images from —
 * widening this to every table with a URL column would turn one narrow
 * export helper into a general "fetch any URL an admin can name" proxy.
 */
const isKnownUpload = async (url, companyId) => {
  const companyWhere = (col) =>
    companyId !== undefined && companyId !== null ? { [col]: { [Op.or]: [companyId, null] } } : {};

  const [decoration, frame, template] = await Promise.all([
    Decoration.findOne({
      where: { file_url: url, ...companyWhere('company_id') },
      attributes: ['id'],
      paranoid: false,
    }),
    FrameStyle.findOne({
      where: { file_url: url, ...companyWhere('company_id') },
      attributes: ['id'],
      paranoid: false,
    }),
    EventTemplate.findOne({
      where: { background_image: url, ...companyWhere('company_id') },
      attributes: ['id'],
      paranoid: false,
    }),
  ]);

  return !!(decoration || frame || template);
};

/**
 * Fetches one of OUR uploaded files and hands it back as a data URI.
 *
 * Exists for canvas-based exports (the templates PNG download): the storage
 * bucket sends no `Access-Control-Allow-Origin`, so a `<canvas>` that has
 * drawn a decoration/frame/background image straight from its S3 URL is
 * "tainted" and refuses `toDataURL()`/`toBlob()` with a SecurityError. The
 * browser cannot fetch its own image to work around that either — the server
 * has no such restriction, so this inlines it first.
 *
 * SSRF-guarded the same way as the decoration/frame-style recolour reads:
 * only the CONFIGURED storage base (S3 bucket or local `/uploads/`) is
 * accepted, never an arbitrary caller-supplied host.
 */
const readAsDataUri = async (fileUrl, companyId = 1) => {
  const url = String(fileUrl || '').trim();
  if (!url) throw ApiError.badRequest('A file URL is required.');

  const config = await getMediaSettings(companyId);
  const appUrl = (process.env.APP_URL || '').replace(/\/+$/, '');

  const localPrefixes = ['/uploads/', `${appUrl}/uploads/`].filter(Boolean);
  for (const prefix of localPrefixes) {
    if (prefix && url.startsWith(prefix)) {
      const relative = url.slice(prefix.length);
      const full = path.resolve(__dirname, '../../uploads', relative);
      const root = path.resolve(__dirname, '../../uploads');
      if (!full.startsWith(root + path.sep)) {
        throw ApiError.badRequest('That file path is not allowed.');
      }
      if (!fs.existsSync(full)) throw ApiError.notFound('That file no longer exists.');
      const buffer = fs.readFileSync(full);
      const ext = path.extname(full).toLowerCase();
      const mime = ext === '.svg' ? 'image/svg+xml'
        : ext === '.png' ? 'image/png'
        : ext === '.webp' ? 'image/webp'
        : (ext === '.jpg' || ext === '.jpeg') ? 'image/jpeg'
        : 'application/octet-stream';
      return { dataUri: `data:${mime};base64,${buffer.toString('base64')}`, contentType: mime };
    }
  }

  const remoteBases = [
    config.aws_url,
    config.aws_bucket
      ? `https://${config.aws_bucket}.s3.${config.aws_region || 'us-east-1'}.amazonaws.com`
      : null,
  ]
    .filter(Boolean)
    .map((base) => String(base).replace(/\/+$/, ''));

  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw ApiError.badRequest('That is not a valid file URL.');
  }

  if (!['http:', 'https:'].includes(parsed.protocol) || isInternalHost(parsed.hostname)) {
    throw ApiError.badRequest('That file is not one of our uploads.');
  }

  if (!remoteBases.some((base) => url.startsWith(`${base}/`))) {
    // Fall back to "is this URL already sitting on one of our own rows".
    //
    // Storage settings are per-environment: a database restored from
    // production carries CDN URLs (e.g. CloudFront) that a local,
    // unconfigured environment's `remoteBases` above knows nothing about —
    // without this, every seeded decoration/frame/template background
    // becomes un-exportable there even though the row plainly names the file.
    // Still gated on `isInternalHost` above, since these are free-text columns.
    if (!(await isKnownUpload(url, companyId))) {
      throw ApiError.badRequest('That file is not one of our uploads.');
    }
  }

  const response = await axios.get(url, {
    timeout: 15000,
    responseType: 'arraybuffer',
    maxContentLength: 15 * 1024 * 1024,
  });
  const buffer = Buffer.from(response.data);
  const contentType = response.headers['content-type'] || 'application/octet-stream';
  return { dataUri: `data:${contentType};base64,${buffer.toString('base64')}`, contentType };
};

module.exports = {
  upload,
  uploadDataUri,
  uploadDataUriFields,
  uploadDataUriArray,
  uploadDataUrisInHtml,
  uploadMultiple,
  deleteFile,
  deleteByUrl,
  s3KeyFromUrl,
  listFiles,
  createFolder,
  getMediaSettings,
  copyFile,
  moveFile,
  renameFile,
  readAsDataUri,
  // Aliases used by approval.service.js
  // Media uploads cannot be re-executed from stored data; approval just activates the already-uploaded file
  create: async () => null,
  update: async () => null,
  remove: deleteFile,
};
