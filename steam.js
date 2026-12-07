const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const fs = require('node:fs/promises');
const path = require('node:path');
const { validateFolder } = require('./installer');

const run = promisify(execFile);

async function steamRoots() {
  const keys = [
    ['HKCU\\Software\\Valve\\Steam', 'SteamPath'],
    ['HKLM\\Software\\WOW6432Node\\Valve\\Steam', 'InstallPath'],
    ['HKLM\\Software\\Valve\\Steam', 'InstallPath'],
  ];
  const roots = await Promise.all(keys.map(async ([key, name]) => {
    try {
      const { stdout } = await run('reg.exe', ['query', key, '/v', name], {
        windowsHide: true, timeout: 4000,
      });
      return stdout.match(/REG_(?:EXPAND_)?SZ\s+([^\r\n]+)/i)?.[1].trim();
    } catch {
      return undefined;
    }
  }));
  for (const base of [process.env['ProgramFiles(x86)'], process.env.ProgramFiles]) {
    if (base) roots.push(path.join(base, 'Steam'));
  }
  return roots.filter(Boolean);
}

async function readVdf(file) {
  return fs.readFile(file, 'utf8').catch(() => '');
}

async function findSteamGame(game, roots) {
  roots ??= await steamRoots();
  const libraries = new Map();
  const add = folder => {
    if (path.isAbsolute(folder)) libraries.set(path.normalize(folder).toLowerCase(), folder);
  };
  for (const root of roots) {
    add(root);
    const vdf = await readVdf(path.join(root, 'steamapps', 'libraryfolders.vdf'));
    for (const match of vdf.matchAll(/^\s*"(?:path|\d+)"\s+"((?:\\.|[^"\\])*)"/gim)) {
      add(match[1].replace(/\\([\\"])/g, '$1'));
    }
  }
  for (const library of libraries.values()) {
    const steamapps = path.join(library, 'steamapps');
    const manifest = await readVdf(path.join(steamapps, `appmanifest_${game.steamAppId}.acf`));
    const name = manifest.match(/^\s*"installdir"\s+"([^"\\/]+)"/im)?.[1];
    if (!name || name === '.' || name === '..' || /[:<>|?*]/.test(name)) continue;
    const folder = await validateFolder(game, path.join(steamapps, 'common', name)).catch(() => null);
    if (folder) return folder;
  }
  return null;
}

module.exports = { findSteamGame };
