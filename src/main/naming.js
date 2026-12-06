// The date of a file from its name, and the names Windows accepts.
const path = require('node:path');

// "2024-03-01 21-14-05" (recorders), then "20240301_211405" (phones and cameras).
const DATE = /(20\d\d)[-_.](\d\d)[-_.](\d\d)[ _T-]+(\d\d)[-_.:h](\d\d)[-_.:m](\d\d)/;
const COMPACT = /(?:^|\D)(20\d\d)(\d\d)(\d\d)[ _T-]?(\d\d)(\d\d)(\d\d)(?:\D|$)/;

function guessDate(file, fallback) {
  const name = path.basename(file);
  const match = name.match(DATE) || name.match(COMPACT);
  if (!match) return fallback;
  const [year, month, day, hour, minute, second] = match.slice(1).map(Number);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return fallback;
  return new Date(year, month - 1, day, hour, minute, second).getTime();
}

function validName(name) {
  return typeof name === 'string'
    && name.length > 0
    && name.length < 180
    && name === name.trim()
    && !/[<>:"/\\|?*\u0000-\u001f]/.test(name)
    && !name.endsWith('.')
    && !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name);
}

module.exports = { guessDate, validName };
