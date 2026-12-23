/**
 * App Studio catalogue constants (2026-12-22): what the builder, the design check and the
 * format description all read. The 28 built-in components used to be hard-coded in the
 * builder (defaults) and in appStudioSchema.js (types, allowed properties); they are now
 * DEFINITIONS, copied once per company into `app_studio_components`.
 *
 * A property: { key, label, kind, group, default?, min?, max?, options?, maxLength?, hidden? }
 *   kind    number | color | text | image | choice | toggle | icon; built-ins only: items, menuIcons
 *   hidden  allowed in a design, not shown in the builder's panel (it never was)
 *   role    the palette colour a new or imported piece starts with when the theme has a palette
 *           (`default` stays the code for a theme without one, and for old designs)
 *   since   the app version that can draw it, counted once it is set to something else than its default
 *   suggest icon names the builder tries for a new piece; an icon left out = no icon
 *   showIf  { key: [values] }: only matters (and only shown) while another setting has one of these values
 *
 * Kind items: a list of { side?, icon, activeIcon?, label, raised?, action: { type, target } } (`fields`,
 * `actions`, `min`, `max`). raised = drawn in a filled circle (the bar's colour, its icon in the bar's
 * background); at most one per bar, left out when off. Kind menuIcons: { "<menu slug>": { icon, label? } }.
 */

const KINDS = ['number', 'color', 'text', 'image', 'choice', 'toggle', 'icon'];
// Not offered for a company's own components.
const BUILTIN_KINDS = ['items', 'menuIcons'];
const GROUPS = ['Content', 'Layout', 'Appearance', 'Typography'];

// on_primary = words and icons on a primary-coloured button.
const COLOR_ROLES = ['primary', 'on_primary', 'secondary', 'background', 'surface', 'text', 'muted', 'border', 'success', 'error'];

const BINDINGS = {
    'event.details': 'Event details (name, picture, date, venue)',
    'event.name': 'Event name',
    'event.bannerImage': 'Event banner picture',
    'event.startDateTime': 'Event start date and time',
    'event.agenda': 'Agenda sessions',
    'event.venue': 'Venue',
    'event.gallery': 'Gallery pictures',
    'event.participants': 'Participants',
    'event.speakers': 'Speakers',
    'event.announcements': 'Announcements',
    'event.wishes': 'Wishes',
    'participant.profile': 'The signed-in guest',
    'participant.enabledMenus': 'Menus switched on for the event',
    'participant.eventPass': 'The guest\'s event pass (QR)',
};
const ACTIONS = {
    none: 'Nothing',
    navigate: 'Open a screen of this design (target = screen id)',
    open_module: 'Open an event module (target = module name)',
    open_url: 'Open a web page (target = https link)',
    share: 'Share',
    show_dialog: 'Show a message',
    go_back: 'Go back to the page before',
    open_app_page: 'Open a page of the app outside the event (target = page name, see appPages)',
};
/** The first app version that knows an action; the others are in every version. */
const ACTION_SINCE = { go_back: '2.1.0', open_app_page: '2.1.0' };
const APP_PAGES = {
    home: 'Home', my_events: 'My Events', notifications: 'Notifications', settings: 'Settings', profile: 'Profile', scan_qr: 'Scan QR',
};

/**
 * The event menus a guest can have: slug → its name and the icons that suit it, best first
 * (the EventInvit icon library's names, then the built-in ones). Which of them show is the
 * client's choice (participant.enabledMenus), never the design's. A copy in another event
 * category has a number behind it (gallery-2) and uses the same icon.
 */
const MENUS = {
    'event-information': { label: 'Event Info', icons: ['info_filled', 'info'] },
    agenda: { label: 'Agenda', icons: ['agenda_filled', 'agenda', 'calendar-days'] },
    venue: { label: 'Venue', icons: ['location_filled', 'location', 'map-pin'] },
    gallery: { label: 'Gallery', icons: ['gallery_filled', 'gallery', 'image'] },
    media: { label: 'Media', icons: ['gallery_filled', 'gallery', 'image'] },
    wishes: { label: 'Wishes', icons: ['heart_filled', 'heart'] },
    family: { label: 'Family', icons: ['family_filled', 'family', 'users'] },
    'live-streaming': { label: 'Live', icons: ['live_filled', 'live', 'play'] },
    'event-invitation': { label: 'Invitation', icons: ['invitation_filled', 'invitation', 'mail'] },
    rsvp: { label: 'RSVP', icons: ['rsvp_filled', 'rsvp', 'ticket'] },
    participants: { label: 'Participants', icons: ['participants_filled', 'participants', 'users'] },
    guests: { label: 'Guests', icons: ['guests_filled', 'guests', 'user-round'] },
    'invite-share': { label: 'Share', icons: ['share_filled', 'share', 'share-2'] },
    'social-wall': { label: 'Social Wall', icons: ['social_wall_filled', 'social_wall', 'camera'] },
    'social-links': { label: 'Social Links', icons: ['social_links', 'link'] },
    'near-by': { label: 'Near By', icons: ['near_by_filled', 'near_by', 'navigation'] },
    downloads: { label: 'Downloads', icons: ['downloads', 'download'] },
    chat: { label: 'Chat', icons: ['chat_filled', 'chat', 'message-circle'] },
    'contact-us': { label: 'Contact', icons: ['contact_filled', 'contact', 'phone'] },
    'qr-code': { label: 'QR Code', icons: ['scan_qr', 'qr-code'] },
};
/** The icon of an enabled menu the design names no icon for: the first of these the library has. */
const DEFAULT_MENU_ICONS = ['info_filled', 'info', 'menu', 'star'];
const STAGES = { all: 'Always', pre: 'Before the event', during: 'During the event', post: 'After the event' };

/** The icons built into the builder (Lucide). The admin portal maps the same names: studio-icons.ts. */
const BUILTIN_ICON_SET = 'lucide';
const BUILTIN_ICONS = [
    'home', 'menu', 'search', 'plus', 'check', 'x', 'info', 'settings', 'bell', 'star', 'heart', 'gift', 'music', 'video',
    'image', 'camera', 'calendar', 'calendar-days', 'clock', 'map-pin', 'map', 'navigation', 'car', 'plane', 'hotel',
    'users', 'user', 'user-round', 'phone', 'mail', 'message-circle', 'send', 'share-2', 'link', 'globe', 'ticket',
    'scan-line', 'qr-code', 'download', 'upload', 'arrow-left', 'arrow-right', 'chevron-left', 'chevron-right',
    'eye', 'lock', 'sun', 'moon', 'sparkles', 'party-popper', 'cake', 'utensils', 'wine', 'mic', 'play', 'file-text',
    'shopping-bag', 'award', 'briefcase', 'flower-2', 'crown', 'gem',
];

/** Every property a built-in component accepts, with the limits the builder always had. */
const prop = (key, label, kind, group, rest = {}) => ({ key, label, kind, group, ...rest });
const PROPS = [
    prop('title', 'Component name', 'text', 'Content', { maxLength: 200 }),
    prop('text', 'Text', 'text', 'Content', { maxLength: 2000 }),
    prop('subtitle', 'Subtitle', 'text', 'Content', { maxLength: 300 }),
    prop('asset', 'Picture', 'image', 'Content'),
    prop('icon', 'Icon', 'icon', 'Content'),
    prop('width', 'Width', 'choice', 'Layout', { options: ['fill', 'half', 'fit'], default: 'fill' }),
    prop('height', 'Height', 'number', 'Layout', { min: 0, max: 500, default: 0 }),
    prop('padding', 'Padding', 'number', 'Layout', { min: 0, max: 500, default: 14 }),
    prop('margin', 'Margin top', 'number', 'Layout', { min: 0, max: 500, default: 8 }),
    prop('align', 'Alignment', 'choice', 'Layout', { options: ['left', 'center', 'right'], default: 'left' }),
    prop('columns', 'Columns', 'number', 'Layout', { min: 2, max: 5, default: 3 }),
    prop('background', 'Background', 'color', 'Appearance', { default: '#FFFFFF' }),
    prop('color', 'Text colour', 'color', 'Appearance', { default: '#42242C' }),
    prop('radius', 'Corner radius', 'number', 'Appearance', { min: 0, max: 100, default: 14 }),
    prop('borderWidth', 'Border width', 'number', 'Appearance', { min: 0, max: 10, default: 0 }),
    prop('borderColor', 'Border colour', 'color', 'Appearance', { default: '#E5D7D0' }),
    prop('opacity', 'Opacity', 'number', 'Appearance', { min: 10, max: 100, default: 100 }),
    prop('shadow', 'Drop shadow', 'toggle', 'Appearance', { default: false }),
    // Which of the theme's two fonts; a design from before there were two has the same one in both.
    prop('fontRole', 'Font', 'choice', 'Typography', { options: ['body', 'heading'], default: 'body' }),
    prop('fontSize', 'Size', 'number', 'Typography', { min: 8, max: 48, default: 16 }),
    prop('fontWeight', 'Weight', 'choice', 'Typography', { options: ['300', '400', '500', '600', '700', '800'], default: '600' }),
];

/** The look added on 2026-12-22 to pieces that had one: only counts (and shows) with this style. */
const APP_NEXT = '2.1.0';
const styled = (style, key, label, kind, group, rest = {}) => prop(key, label, kind, group, { ...rest, showIf: { style: [style], ...(rest.showIf || {}) } });
const styleProp = (options) => prop('style', 'Style', 'choice', 'Content', { options, default: 'classic', since: APP_NEXT });
const PRIMARY = { default: '#813D4E', role: 'primary' };
const ON_PRIMARY = { default: '#FFFFFF', role: 'on_primary' };
const ACCENT = { default: '#C9A06A', role: 'secondary' };
const WORDS = { default: '#42242C', role: 'text' };
const PAPER = { default: '#FFFFFF', role: 'surface' };
const PIN = ['location_filled', 'location', 'map-pin'];
const ITEM_ACTIONS = ['navigate', 'open_module', 'open_app_page', 'share'];

/**
 * Settings only one built-in has, put after the common ones. For whoever draws them:
 * the countdown's title pill sits half over the card's top edge (the card moves down by that
 * half, so the piece above stays free); the bar with items is pinned to the screen's bottom.
 */
const EXTRA = {
    button: [
        prop('position', 'Position on the page', 'choice', 'Layout', { options: ['start', 'center', 'end'], default: 'start', since: APP_NEXT }),
    ],
    countdown: [
        styleProp(['classic', 'card']),
        styled('card', 'showPill', 'Title on the top edge', 'toggle', 'Content', { default: true }),
        styled('card', 'icon', 'Title icon', 'icon', 'Content', { suggest: ['calendar_filled', 'calendar-days', 'calendar'] }),
        styled('card', 'pillBackground', 'Title background', 'color', 'Appearance', PRIMARY),
        styled('card', 'pillColor', 'Title words', 'color', 'Appearance', ON_PRIMARY),
        styled('card', 'labelColor', 'Days, hours… words', 'color', 'Appearance', WORDS),
        styled('card', 'separators', 'Lines between', 'toggle', 'Appearance', { default: true }),
        styled('card', 'lineColor', 'Line colour', 'color', 'Appearance', ACCENT),
    ],
    venue: [
        styleProp(['classic', 'photo_card']),
        styled('photo_card', 'photoSide', 'Photo', 'choice', 'Content', { options: ['right', 'left', 'none'], default: 'right' }),
        styled('photo_card', 'chevron', 'Arrow', 'toggle', 'Content', { default: true }),
        styled('photo_card', 'iconColor', 'Icon colour', 'color', 'Appearance', PRIMARY),
        styled('photo_card', 'titleColor', 'Title colour', 'color', 'Appearance', PRIMARY),
        styled('photo_card', 'chevronColor', 'Arrow colour', 'color', 'Appearance', ACCENT),
    ],
    menus: [
        styleProp(['classic', 'cards']),
        styled('cards', 'menuIcons', 'Menu icons', 'menuIcons', 'Content'),
        styled('cards', 'defaultIcon', 'Icon of any other menu', 'icon', 'Content'),
        styled('cards', 'showTitle', 'Show the title', 'toggle', 'Content', { default: false }),
        styled('cards', 'gap', 'Space between', 'number', 'Layout', { min: 0, max: 32, default: 12 }),
        styled('cards', 'iconStyle', 'Icon style', 'choice', 'Appearance', { options: ['circle', 'plain'], default: 'circle' }),
        styled('cards', 'iconColor', 'Circle, or plain icon', 'color', 'Appearance', PRIMARY),
        styled('cards', 'circleIconColor', 'Icon in the circle', 'color', 'Appearance', { ...ON_PRIMARY, showIf: { iconStyle: ['circle'] } }),
        styled('cards', 'cardBackground', 'Card background', 'color', 'Appearance', PAPER),
        styled('cards', 'cardRadius', 'Card corners', 'number', 'Appearance', { min: 0, max: 40, default: 16 }),
        styled('cards', 'cardShadow', 'Card shadow', 'toggle', 'Appearance', { default: true }),
    ],
    // No style setting: a bar with its own items is the new one, without them the old fixed bar.
    bottom: [
        prop('items', 'Items', 'items', 'Content', { min: 2, max: 5, fields: ['icon', 'activeIcon', 'label', 'raised', 'action'], actions: ITEM_ACTIONS, since: APP_NEXT }),
        prop('inactiveColor', 'Other items', 'color', 'Appearance', { ...WORDS, showIf: { items: ['set'] } }),
        prop('indicator', 'Line under the open page', 'toggle', 'Appearance', { default: true, showIf: { items: ['set'] } }),
    ],
};

const common = (key, rest = {}) => ({ ...PROPS.find((p) => p.key === key), ...rest });
/** Pieces new in 2026-12-22: only the settings they use. [type, label, category, description, properties, behaviour] */
const NEW_PARTS = [
    ['curved_hero', 'Curved photo', 'Event components', 'Top of the page: the event picture with a curved edge on one side; names, date and venue on the other. Put it first, not inside another component. Its background must be the page background, because the picture fades into it.', [
        prop('text', 'Names (sample)', 'text', 'Content', { maxLength: 200, default: 'Aarav & Meera' }),
        prop('dateText', 'Date (sample)', 'text', 'Content', { maxLength: 100, default: '24 January 2027' }),
        prop('venueText', 'Venue (sample)', 'text', 'Content', { maxLength: 200, default: 'The Grand Ballroom, Chennai' }),
        prop('asset', 'Picture (sample)', 'image', 'Content'),
        prop('icon', 'Venue icon', 'icon', 'Content', { suggest: PIN }),
        prop('photoSide', 'Photo side', 'choice', 'Layout', { options: ['right', 'left'], default: 'right' }),
        prop('height', 'Height', 'number', 'Layout', { min: 240, max: 520, default: 320 }),
        prop('curve', 'Curve %', 'number', 'Layout', { min: 0, max: 100, default: 100 }),
        prop('margin', 'Margin top', 'number', 'Layout', { min: 0, max: 500, default: 0 }),
        prop('background', 'Background', 'color', 'Appearance', { default: '#FFF9F5', role: 'background' }),
        prop('namesColor', 'Names colour', 'color', 'Appearance', PRIMARY),
        prop('textColor', 'Date and venue colour', 'color', 'Appearance', WORDS),
        prop('accentColor', 'Line colour', 'color', 'Appearance', ACCENT),
        prop('showAccentLine', 'Line along the curve', 'toggle', 'Appearance', { default: true }),
        prop('accentLineWidth', 'Line width', 'number', 'Appearance', { min: 0.5, max: 6, default: 1.5, showIf: { showAccentLine: [true] } }),
        prop('bottomFade', 'Fade the bottom', 'toggle', 'Appearance', { default: true }),
        prop('topShade', 'Shade behind the status bar', 'choice', 'Appearance', { options: ['auto', 'on', 'off'], default: 'auto' }),
    ], { dataSource: 'event.details' }],
    ['section_title', 'Section title', 'Event components', 'A title in the middle with a line on both sides.', [
        prop('text', 'Text', 'text', 'Content', { maxLength: 120, default: 'Explore' }),
        common('padding', { default: 0 }),
        common('margin', { default: 20 }),
        common('color', PRIMARY),
        prop('showLines', 'Lines on both sides', 'toggle', 'Appearance', { default: true }),
        prop('lineColor', 'Line colour', 'color', 'Appearance', { ...ACCENT, showIf: { showLines: [true] } }),
        prop('lineWidth', 'Line width', 'number', 'Appearance', { min: 0.5, max: 6, default: 1, showIf: { showLines: [true] } }),
        common('fontRole', { default: 'heading' }), common('fontSize', { default: 24 }), common('fontWeight', { default: '500' }),
    ], {}],
    ['top_buttons', 'Floating buttons', 'Navigation', 'Round buttons over the top corners of the page, such as back and notifications. They take no space and stay above the curved photo. One per screen, not inside another component.', [
        prop('items', 'Buttons', 'items', 'Content', { min: 1, max: 2, required: true, fields: ['side', 'icon', 'label', 'action'], actions: ['go_back', ...ITEM_ACTIONS] }),
        prop('size', 'Button size', 'number', 'Layout', { min: 32, max: 64, default: 40 }),
        prop('background', 'Button colour', 'color', 'Appearance', PAPER),
        prop('color', 'Icon colour', 'color', 'Appearance', WORDS),
        prop('shadow', 'Drop shadow', 'toggle', 'Appearance', { default: true }),
    ], {}],
];
/** Drawn against the edges of the screen: never inside another component. */
const TOP_LEVEL = new Set(['curved_hero', 'top_buttons']);

/**
 * The palette colour each old piece starts with. Only for new and imported pieces: a saved
 * design keeps the codes it has.
 */
const FILLED = new Set(['button', 'hero']);
const PAGE = new Set(['text', 'divider', 'spacer', 'menus', 'header']);
const TINTED_WORDS = new Set(['countdown', 'bottom']);
const roleOf = (type, key) => {
    if (key === 'borderColor') return 'border';
    if (key === 'background') return FILLED.has(type) ? 'primary' : PAGE.has(type) ? 'background' : 'surface';
    if (key === 'color') return FILLED.has(type) ? 'on_primary' : TINTED_WORDS.has(type) ? 'primary' : 'text';
    return null;
};

const NO_TEXT = new Set(['spacer', 'divider', 'menus', 'bottom', 'container', 'row', 'column', 'grid']);
const HAS_SUBTITLE = new Set(['hero', 'agenda', 'venue']);
const HAS_ICON = new Set(['icon', 'button', 'venue', 'guests', 'wishes', 'qr', 'speakers', 'rsvp', 'profile', 'announcement']);
const LAYOUTS = new Set(['container', 'row', 'column', 'grid', 'card', 'carousel']);

const BASIC = 'Basic elements';
const LAYOUT = 'Layout';
const EVENT = 'Event components';
const NAV = 'Navigation';

/** [type, label, category, property defaults, { dataSource, action, target }] */
const RAW = [
    ['text', 'Text', BASIC, { title: 'Text', text: 'Your text here', height: 38, background: '#FFF9F5', padding: 8 }],
    ['image', 'Image', BASIC, { title: 'Image', text: 'Event image', height: 100, background: '#EDE4E7', radius: 12 }],
    ['button', 'Button', BASIC, { title: 'Button', text: 'View details', background: '#7D4053', color: '#FFFFFF', height: 44, align: 'center' }, { action: 'navigate' }],
    ['icon', 'Icon', BASIC, { title: 'Icon', text: 'Star', height: 40, align: 'center' }],
    ['divider', 'Divider', BASIC, { title: 'Divider', height: 10, padding: 4, background: '#FFF9F5' }],
    ['spacer', 'Spacer', BASIC, { title: 'Spacer', height: 20, background: '#FFF9F5' }],
    ['container', 'Container', LAYOUT, { title: 'Container', height: 75, background: '#F0E9F7' }],
    ['row', 'Row', LAYOUT, { title: 'Row', height: 55, background: '#F0E9F7' }],
    ['column', 'Column', LAYOUT, { title: 'Column', height: 90, background: '#F0E9F7' }],
    ['grid', 'Grid', LAYOUT, { title: 'Grid', height: 90, background: '#F0E9F7' }],
    ['card', 'Card', LAYOUT, { title: 'Card', text: 'Card content', height: 75, shadow: true }],
    ['carousel', 'Carousel', LAYOUT, { title: 'Carousel', text: 'Swipe to explore', height: 120, background: '#F5E9E7' }],
    ['hero', 'Event banner', EVENT, { title: 'A celebration of love', text: 'Aarav & Meera', subtitle: '24 January 2027 • Chennai', height: 180, padding: 18, fontRole: 'heading', background: '#5F293D', color: '#FFF3DF', radius: 16, align: 'center' }, { dataSource: 'event.details' }],
    ['countdown', 'Countdown', EVENT, { title: 'Counting down to forever', text: '24 Jan 2027', background: '#FFFFFF', radius: 16, padding: 12, color: '#813D4E' }, { dataSource: 'event.startDateTime' }],
    ['agenda', 'Agenda', EVENT, { title: 'Event Schedule', text: 'Wedding Ceremony', subtitle: 'Sun, 24 Jan • 10:00 AM', background: '#FFFFFF', padding: 12, radius: 12 }, { dataSource: 'event.agenda' }],
    ['menus', 'Menu grid', EVENT, { title: 'Explore Event', columns: 4, background: '#FFF9F5', padding: 8, radius: 0 }, { dataSource: 'participant.enabledMenus' }],
    ['venue', 'Venue', EVENT, { title: 'Venue', text: 'The Grand Ballroom', subtitle: 'Chennai, Tamil Nadu' }, { dataSource: 'event.venue' }],
    ['guests', 'Participants', EVENT, { title: 'Participants', text: 'View event guests' }, { dataSource: 'event.participants' }],
    ['gallery', 'Gallery', EVENT, { title: 'Gallery', text: 'Memories together', height: 100 }, { dataSource: 'event.gallery' }],
    ['wishes', 'Wishes', EVENT, { title: 'Wedding Wishes', text: 'Send your wishes' }, { dataSource: 'event.wishes' }],
    ['qr', 'QR pass', EVENT, { title: 'My Event Pass', text: 'Show at entry' }, { dataSource: 'participant.eventPass' }],
    ['speakers', 'Speakers', EVENT, { title: 'Speakers', text: 'Meet the speakers' }, { dataSource: 'event.speakers' }],
    ['rsvp', 'RSVP', EVENT, { title: 'RSVP', text: 'Confirm your attendance' }, { action: 'navigate', target: 'RSVP' }],
    ['video', 'Video', EVENT, { title: 'Video', text: 'Watch video', height: 100 }],
    ['header', 'App bar', NAV, { title: 'Welcome, Guest', text: 'Event Invit', height: 52, background: '#FFF9F5', color: '#4A2633', padding: 8, margin: 0, radius: 0 }, { dataSource: 'participant.profile' }],
    ['bottom', 'Bottom nav', NAV, { title: 'Bottom navigation', background: '#FFFFFF', color: '#743E50', height: 55, padding: 5, margin: 0, radius: 0 }, { dataSource: 'participant.enabledMenus' }],
    ['profile', 'Profile', NAV, { title: 'Profile', text: 'Welcome, Guest' }, { dataSource: 'participant.profile' }],
    ['announcement', 'Notice', NAV, { title: 'Announcement', text: 'Welcome to the event!' }, { dataSource: 'event.announcements' }],
];

const isHidden = (type, key) =>
    (key === 'text' && NO_TEXT.has(type))
    || (key === 'subtitle' && !HAS_SUBTITLE.has(type))
    || (key === 'asset' && type !== 'image' && type !== 'venue')
    || (key === 'columns' && type !== 'menus');

const OLD_COMPONENTS = RAW.map(([type, label, category, defaults, behaviour = {}], i) => ({
    type_key: type,
    label,
    category,
    description: null,
    can_hold_children: LAYOUTS.has(type) ? 1 : 0,
    min_app_version: '2.0.0',
    status: 'ready',
    is_builtin: 1,
    sort_order: i + 1,
    behaviour: { dataSource: behaviour.dataSource || null, action: behaviour.action || 'none', target: behaviour.target || null },
    properties: PROPS.filter((p) => p.key !== 'icon' || HAS_ICON.has(type)).map((p) => ({
        ...p,
        ...(type === 'hero' && p.key === 'text' ? { label: 'Event name / heading' } : {}),
        ...(defaults[p.key] !== undefined ? { default: defaults[p.key] } : {}),
        ...(type === 'venue' && p.key === 'asset' ? { label: 'Photo (sample)', showIf: { style: ['photo_card'], photoSide: ['right', 'left'] } } : {}),
        ...(type === 'venue' && p.key === 'icon' ? { suggest: PIN } : {}),
        ...(p.kind === 'color' ? { role: roleOf(type, p.key) } : {}),
        ...(isHidden(type, p.key) ? { hidden: true } : {}),
    })).concat(EXTRA[type] || []),
}));
const NEW_COMPONENTS = NEW_PARTS.map(([type, label, category, description, properties, behaviour], i) => ({
    type_key: type,
    label,
    category,
    description,
    can_hold_children: 0,
    min_app_version: APP_NEXT,
    status: 'ready',
    is_builtin: 1,
    sort_order: RAW.length + i + 1,
    behaviour: { dataSource: behaviour.dataSource || null, action: 'none', target: null },
    properties,
}));
const BUILTIN_COMPONENTS = [...OLD_COMPONENTS, ...NEW_COMPONENTS];

module.exports = {
    KINDS, BUILTIN_KINDS, GROUPS, COLOR_ROLES, BINDINGS, ACTIONS, ACTION_SINCE, APP_PAGES, MENUS, DEFAULT_MENU_ICONS, TOP_LEVEL, STAGES,
    BUILTIN_ICON_SET, BUILTIN_ICONS, BUILTIN_COMPONENTS,
};
