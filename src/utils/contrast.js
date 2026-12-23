/** WCAG relative luminance of #RRGGBB. */
const luminance = (hex) => {
    const [r, g, b] = [1, 3, 5].map((i) => {
        const c = parseInt(hex.slice(i, i + 2), 16) / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const DARK_WORDS = '#111111';
/** White or near-black, whichever reads better on this colour. */
const readableOn = (hex) => {
    const back = luminance(hex) + 0.05;
    return 1.05 / back >= back / (luminance(DARK_WORDS) + 0.05) ? '#FFFFFF' : DARK_WORDS;
};

module.exports = { readableOn };
