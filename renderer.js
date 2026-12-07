const games = [...document.querySelectorAll('input[name="game"]')];
const selectedGame = () => games.find(game => game.checked).value;
const folder = document.querySelector('#folder');
const choose = document.querySelector('#choose');
const install = document.querySelector('#install');
const status = document.querySelector('#status');
const extractProgress = document.querySelector('#extract-progress');
const shortcut = document.querySelector('#shortcut');
const toolsStatus = document.querySelector('#tools-status');
const selectedTitle = document.querySelector('#selected-title');
const maximizeButton = document.querySelector('[data-window-action="toggle-maximize"]');

for (const button of document.querySelectorAll('[data-window-action]')) {
  button.addEventListener('click', () => {
    window.patch.windowAction(button.dataset.windowAction).catch(error => show(error.message, true));
  });
}
window.patch.onMaximized(maximized => {
  const label = maximized ? 'Khôi phục kích thước' : 'Phóng to';
  maximizeButton.classList.toggle('restoring', maximized);
  maximizeButton.title = label;
  maximizeButton.setAttribute('aria-label', label);
});

function show(message, error = false, percent) {
  status.textContent = message;
  status.classList.toggle('error', error);
  extractProgress.hidden = percent === undefined;
  if (Number.isFinite(percent)) extractProgress.value = percent;
  else extractProgress.removeAttribute('value');
}

function setBusy(busy) {
  for (const game of games) game.disabled = busy;
  choose.disabled = busy;
  shortcut.disabled = busy || !folder.value;
  install.disabled = busy || !folder.value;
}

async function detect() {
  const game = games.find(input => input.checked);
  selectedTitle.textContent = [...game.closest('label').querySelectorAll('strong, small')]
    .map(part => part.textContent).join(' ');
  folder.value = '';
  toolsStatus.textContent = '';
  setBusy(true);
  show('Đang tìm game trong Steam…');
  try {
    const result = await window.patch.detect(selectedGame());
    folder.value = result.folder || '';
    show(result.folder ? 'Đã tìm thấy game qua Steam. Patch có thể ghi đè các file trùng tên.' :
      'Không tìm thấy bản cài hợp lệ trong Steam. Bạn có thể chọn thư mục thủ công.');
  } catch {
    show('Không đọc được thư viện Steam. Bạn có thể chọn thư mục thủ công.');
  } finally {
    setBusy(false);
  }
}

for (const game of games) game.addEventListener('change', detect);

choose.addEventListener('click', async () => {
  folder.value = '';
  toolsStatus.textContent = '';
  setBusy(true);
  try {
    const result = await window.patch.choose(selectedGame());
    folder.value = result.folder || '';
    show(result.error || (result.folder ?
      'Đã xác nhận thư mục. Patch có thể ghi đè các file trùng tên.' :
      'Chọn thư mục cài đặt của game.'), !!result.error);
  } catch (error) {
    show(error.message, true);
  } finally {
    setBusy(false);
  }
});

document.querySelector('form').addEventListener('submit', async event => {
  event.preventDefault();
  if (install.disabled) return;
  setBusy(true);
  document.body.classList.add('installing');
  try {
    const result = await window.patch.install(selectedGame());
    if (result.error) {
      show(result.error, true);
      return;
    }
    const message = result.shortcutError ?
      `Chưa tạo được shortcut Desktop. ${result.shortcutError}` :
      'Bạn có thể mở biểu tượng game trên Desktop để chơi.';
    show(`Cài patch thành công. Đã cập nhật ${result.count} file. ${message}`);
  } catch (error) {
    show(error.message, true);
  } finally {
    document.body.classList.remove('installing');
    setBusy(false);
  }
});

shortcut.addEventListener('click', async () => {
  setBusy(true);
  try {
    const result = await window.patch.shortcut(selectedGame());
    const messages = {
      existing: 'Shortcut game đã được thiết lập trên Desktop.',
      updated: 'Đã cập nhật shortcut game trên Desktop.',
      created: 'Đã tạo shortcut game trên Desktop.',
    };
    toolsStatus.textContent = result.shortcutError || messages[result.shortcut];
    toolsStatus.classList.toggle('error', !!result.shortcutError);
  } catch (error) {
    toolsStatus.textContent = error.message;
    toolsStatus.classList.add('error');
  } finally {
    setBusy(false);
  }
});

window.patch.onProgress((message, percent) => show(message, false, percent));
detect();
