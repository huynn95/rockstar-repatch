const fs = require('node:fs/promises');
const path = require('node:path');
const { validateFolder } = require('./installer');

async function createGameShortcut(game, folder, desktop, shell, publicDesktop) {
  const root = await validateFolder(game, folder);
  const launcher = path.join(root, game.launcher);
  const target = game.launcherScript ? path.join(root, game.launcherScript) : launcher;
  const icon = path.join(root, game.executable);
  for (const file of new Set([target, launcher])) {
    const name = path.basename(file);
    const info = await fs.lstat(file).catch(error => {
      if (error.code === 'ENOENT') throw new Error(`Không tìm thấy ${name} trong thư mục game.`);
      throw error;
    });
    if (!info.isFile()) throw new Error(`File chạy không hợp lệ: ${name}.`);
  }

  const filename = `${game.title}.lnk`;
  for (const location of [desktop, publicDesktop].filter(Boolean)) {
    const existing = path.join(location, filename);
    const info = await fs.lstat(existing).catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (!info) continue;
    let shortcut;
    try {
      if (info.isFile()) shortcut = shell.readShortcutLink(existing);
    } catch {
      // An unreadable shortcut still reserves the name.
    }
    const currentTarget = shortcut?.target && path.normalize(shortcut.target).toLowerCase();
    if (currentTarget === target.toLowerCase() || currentTarget === launcher.toLowerCase()) {
      if (currentTarget === target.toLowerCase() &&
          shortcut.cwd && path.normalize(shortcut.cwd).toLowerCase() === root.toLowerCase() &&
          shortcut.icon && path.normalize(shortcut.icon).toLowerCase() === icon.toLowerCase() &&
          shortcut.iconIndex === 0) {
        return 'existing';
      }
      if (!shell.writeShortcutLink(existing, 'update', { target, cwd: root, icon, iconIndex: 0 })) {
        throw new Error('Không cập nhật được shortcut trên Desktop.');
      }
      return 'updated';
    }
    throw new Error(`Desktop đã có shortcut tên “${game.title}” trỏ sang vị trí khác. Hãy đổi tên shortcut đó trước.`);
  }
  if (!shell.writeShortcutLink(path.join(desktop, filename), 'create', {
    target, cwd: root, icon, iconIndex: 0,
  })) {
    throw new Error('Không ghi được shortcut vào Desktop.');
  }
  return 'created';
}

module.exports = { createGameShortcut };
