const fs = require('node:fs/promises');
const { createWriteStream } = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { spawn } = require('node:child_process');
const { crc32 } = require('node:zlib');
const { Readable, Transform, Writable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { configure, Reader, ZipReader } = require('@zip.js/zip.js');

const extractionChunkSize = 1024 * 1024;
configure({ chunkSize: extractionChunkSize });

const patchCdn = 'https://vn-mp.com/cdn/';

const games = {
  gtavEnhanced: {
    title: 'Grand Theft Auto V Enhanced',
    launcher: 'PlayGTAV.exe',
    steamAppId: '3240220',
    executable: 'GTA5_Enhanced.exe',
    files: ['update/update.rpf'],
    password: '3240220',
  },
  gtav: {
    title: 'Grand Theft Auto V Legacy',
    launcher: 'PlayGTAV.exe',
    launcherScript: 'PlayGTAV.bat',
    steamAppId: '271590',
    executable: 'GTA5.exe',
    files: ['update/update.rpf'],
    password: '271590',
    sha256: 'f00e4f847399dfcbdaaea4f743c66d77462833b0e6946f411fa317c4e706e85c',
  },
  rdr2: {
    title: 'Red Dead Redemption 2',
    launcher: 'Launcher.exe',
    steamAppId: '1174180',
    executable: 'RDR2.exe',
    files: ['update_1.rpf'],
    password: '1174180',
  },
};

async function stat(file) {
  return fs.lstat(file).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
}

async function validateFolder(game, folder) {
  const root = await fs.realpath(folder);
  for (const marker of [game.executable, ...game.files]) {
    if (!(await stat(path.join(root, marker)))?.isFile()) {
      throw new Error(`Sai thư mục game. Không tìm thấy ${marker}.`);
    }
  }
  return root;
}

async function download(game, archive, progress) {
  const url = new URL(`${game.steamAppId}.zip`, patchCdn);
  const response = await fetch(url, {
    redirect: 'manual',
    signal: AbortSignal.timeout(3_600_000),
  }).catch(error => {
    throw new Error('Không kết nối được với máy chủ tải patch.', { cause: error });
  });
  if (response.status !== 200 || !response.body) {
    await response.body?.cancel();
    throw new Error(`Không tải được gói patch (HTTP ${response.status}).`);
  }
  const contentType = response.headers.get('content-type')?.split(';')[0].trim();
  if (!['application/zip', 'application/x-zip-compressed', 'application/octet-stream'].includes(contentType)) {
    await response.body.cancel();
    throw new Error('Máy chủ không trả về file ZIP.');
  }
  const total = Number(response.headers.get('content-length'));
  const hash = game.sha256 ? createHash('sha256') : null;
  let bytes = 0;
  let lastUpdate = 0;
  await pipeline(Readable.fromWeb(response.body), new Transform({
    transform(chunk, encoding, callback) {
      bytes += chunk.length;
      hash?.update(chunk);
      if (Date.now() - lastUpdate >= 200) {
        progress(total ? `Đang tải ZIP… ${Math.min(100, Math.floor(bytes * 100 / total))}%` :
          `Đang tải ZIP… ${Math.floor(bytes / 1048576)} MB`);
        lastUpdate = Date.now();
      }
      callback(null, chunk);
    },
  }), createWriteStream(archive, { flags: 'wx' }));
  if (total && bytes !== total) throw new Error('File ZIP tải chưa đủ.');
  if (hash && hash.digest('hex') !== game.sha256) {
    throw new Error('Gói patch tải về không khớp SHA-256 của phiên bản được hỗ trợ.');
  }
}

function archivePath(entry) {
  const parts = entry.filename.replace(/\\/g, '/').replace(/\/$/, '').split('/');
  if (parts.some(part => !part || /^\.\.?$/.test(part) ||
      /[<>:"|?*\x00-\x1f]|[. ]$/.test(part) ||
      /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part))) {
    throw new Error(`Đường dẫn ZIP không hợp lệ: ${entry.filename}`);
  }
  return parts;
}

class ArchiveReader extends Reader {
  constructor(handle, size) {
    super();
    this.handle = handle;
    this.size = size;
  }

  async readUint8Array(offset, length) {
    const chunk = new Uint8Array(Math.min(length, Math.max(0, this.size - offset)));
    let read = 0;
    while (read < chunk.length) {
      const { bytesRead } = await this.handle.read(chunk, read, chunk.length - read, offset + read);
      if (!bytesRead) break;
      read += bytesRead;
    }
    return chunk.subarray(0, read);
  }
}

async function extractLargeEntry(archive, entry, destination, password, progress) {
  if (process.platform !== 'win32' || !process.env.SystemRoot || !entry.zipCrypto ||
      entry.uncompressedSize < 128 * 1024 * 1024 || !/^[\w. -]+(?:\/[\w. -]+)*$/.test(entry.filename)) {
    return false;
  }

  // Only read the selected entry from stdout. The extractor never writes archive paths itself.
  const child = spawn(path.join(process.env.SystemRoot, 'System32', 'tar.exe'), [
    '-xOf', archive, '--passphrase', password, '--', entry.filename,
  ], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  const exit = new Promise(resolve => {
    child.once('error', () => resolve(false));
    child.once('close', code => resolve(code === 0));
  });
  let bytes = 0;
  let checksum = 0;
  let created = false;
  const destinationStream = createWriteStream(destination, {
    flags: 'wx', highWaterMark: extractionChunkSize,
  });
  destinationStream.once('open', () => { created = true; });
  const output = pipeline(child.stdout, new Transform({
    transform(chunk, encoding, callback) {
      bytes += chunk.length;
      if (bytes > entry.uncompressedSize) {
        callback(new Error('Kích thước file giải nén không khớp với ZIP.'));
        return;
      }
      checksum = crc32(chunk, checksum);
      progress(bytes);
      callback(null, chunk);
    },
  }), destinationStream)
    .then(() => true, () => {
      child.kill();
      return false;
    });

  const [extracted, written] = await Promise.all([exit, output]);
  if (extracted && written && bytes === entry.uncompressedSize && checksum === entry.crc32) return true;
  if (created) await fs.rm(destination, { force: true });
  return false;
}

async function extract(archive, destination, password, progress) {
  const handle = await fs.open(archive, 'r');
  try {
    const zip = new ZipReader(new ArchiveReader(handle, (await handle.stat()).size));
    try {
      const files = [];
      const seen = new Set();
      for await (const entry of zip.getEntriesGenerator()) {
        const parts = archivePath(entry);
        if (entry.directory) continue;
        const key = parts.join('/').toLowerCase();
        if (seen.has(key)) throw new Error(`ZIP có file trùng tên: ${entry.filename}`);
        seen.add(key);
        files.push({ entry, parts });
      }
      if (!files.length) throw new Error('ZIP không có file để cài.');
      const totalBytes = files.reduce((sum, { entry }) => sum + entry.uncompressedSize, 0);
      let completedBytes = 0;
      let completedFiles = 0;
      let lastUpdate = 0;
      let lastPercent = -1;
      let lastReportedFiles = -1;
      const report = (currentBytes = 0) => {
        const estimated = completedFiles === files.length ? 100 : totalBytes ?
          Math.min(99, Math.floor((completedBytes + currentBytes) * 100 / totalBytes)) : 0;
        const percent = Math.max(lastPercent, estimated);
        lastUpdate = Date.now();
        if (percent === lastPercent && completedFiles === lastReportedFiles) return;
        lastPercent = percent;
        lastReportedFiles = completedFiles;
        progress(`Đang kiểm tra và giải nén ZIP… ${percent}% · ${completedFiles}/${files.length} file`, percent);
      };
      report();
      for (const { entry, parts } of files) {
        const file = path.join(destination, ...parts);
        await fs.mkdir(path.dirname(file), { recursive: true });
        const update = bytes => {
          if (Date.now() - lastUpdate >= 200) report(bytes);
        };
        if (!(await extractLargeEntry(archive, entry, file, password, update))) {
          await entry.getData(Writable.toWeb(createWriteStream(file, {
            flags: 'wx', highWaterMark: extractionChunkSize,
          })), {
            password,
            checkSignature: true,
            useWebWorkers: false,
            onprogress(bytes, total) {
              if (total) update(entry.uncompressedSize * Math.min(1, bytes / total));
            },
          });
        }
        completedBytes += entry.uncompressedSize;
        completedFiles++;
        report();
      }
      return files.map(({ parts }) => parts);
    } finally {
      await zip.close();
    }
  } finally {
    await handle.close();
  }
}

async function applyPatch(root, staging, files) {
  const changes = [];
  const directories = [];
  try {
    for (const parts of files) {
      const [name] = parts.slice(-1);
      let parent = root;
      for (const segment of parts.slice(0, -1)) {
        parent = path.join(parent, segment);
        const existing = await stat(parent);
        if (!existing) {
          await fs.mkdir(parent);
          directories.push(parent);
        } else if (!existing.isDirectory() || existing.isSymbolicLink()) {
          throw new Error(`Thư mục đích không hợp lệ: ${parent}`);
        }
      }
      const target = path.join(parent, name);
      const existing = await stat(target);
      if (existing && !existing.isFile()) throw new Error(`File đích không hợp lệ: ${target}`);
      const change = { target, backup: null, installed: false };
      changes.push(change);
      if (existing) {
        const backup = path.join(staging, `backup-${changes.length}`);
        await fs.rename(target, backup);
        change.backup = backup;
      }
      await fs.rename(path.join(staging, 'files', ...parts), target);
      change.installed = true;
    }
  } catch (error) {
    const failures = [];
    for (const change of changes.reverse()) {
      try {
        if (change.installed) await fs.unlink(change.target);
        if (change.backup) await fs.rename(change.backup, change.target);
      } catch {
        failures.push(change.target);
      }
    }
    for (const directory of directories.reverse()) {
      await fs.rmdir(directory).catch(() => {});
    }
    if (failures.length) {
      const recovery = new Error(`${error.message} Không thể khôi phục ${failures.length} file. Bản sao lưu: ${staging}`);
      recovery.keepStaging = true;
      throw recovery;
    }
    throw error;
  }
}

async function install(game, folder, progress, fetchArchive = download) {
  const root = await validateFolder(game, folder);
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'rockstar-patch-'));
  let staging;
  let keepStaging = false;
  try {
    const archive = path.join(temp, 'patch.zip');
    progress('Đang chuẩn bị ZIP…');
    await fetchArchive(game, archive, progress);
    await validateFolder(game, root);
    staging = await fs.mkdtemp(path.join(root, '.patch-'));
    progress('Đang kiểm tra và giải nén ZIP…', null);
    const files = await extract(archive, path.join(staging, 'files'), game.password, progress);
    await validateFolder(game, root);
    progress('Đang cài patch…');
    await applyPatch(root, staging, files);
    return files.length;
  } catch (error) {
    keepStaging = error.keepStaging;
    throw error;
  } finally {
    await fs.rm(temp, { recursive: true, force: true }).catch(() => {});
    if (staging && !keepStaging) {
      await fs.rm(staging, { recursive: true, force: true }).catch(() => {});
    }
  }
}

module.exports = { games, validateFolder, install };
