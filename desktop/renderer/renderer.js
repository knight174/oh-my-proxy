const elements = {
  target: document.querySelector('#target'),
  upstreamProxy: document.querySelector('#upstreamProxy'),
  host: document.querySelector('#host'),
  port: document.querySelector('#port'),
  targetError: document.querySelector('#targetError'),
  upstreamProxyError: document.querySelector('#upstreamProxyError'),
  portError: document.querySelector('#portError'),
  pathsError: document.querySelector('#pathsError'),
  paths: document.querySelector('#paths'),
  pathRewrite: document.querySelector('#pathRewrite'),
  defaultHeaders: document.querySelector('#defaultHeaders'),
  toggleDefaultHeaders: document.querySelector('#toggleDefaultHeaders'),
  headers: document.querySelector('#headers'),
  requestHeaders: document.querySelector('#requestHeaders'),
  profileList: document.querySelector('#profileList'),
  newProfileDialog: document.querySelector('#newProfileDialog'),
  newProfileName: document.querySelector('#newProfileName'),
  newProfilePort: document.querySelector('#newProfilePort'),
  newProfileError: document.querySelector('#newProfileError'),
  confirmNewProfile: document.querySelector('#confirmNewProfile'),
  importProfileDialog: document.querySelector('#importProfileDialog'),
  importProfileSummary: document.querySelector('#importProfileSummary'),
  importProfileName: document.querySelector('#importProfileName'),
  importProfilePort: document.querySelector('#importProfilePort'),
  importProfileError: document.querySelector('#importProfileError'),
  confirmImportProfile: document.querySelector('#confirmImportProfile'),
  importCurlDialog: document.querySelector('#importCurlDialog'),
  curlInput: document.querySelector('#curlInput'),
  curlImportError: document.querySelector('#curlImportError'),
  curlPreview: document.querySelector('#curlPreview'),
  curlPreviewCount: document.querySelector('#curlPreviewCount'),
  curlPreviewList: document.querySelector('#curlPreviewList'),
  confirmCurlImport: document.querySelector('#confirmCurlImport'),
  confirmDialog: document.querySelector('#confirmDialog'),
  confirmDialogTitle: document.querySelector('#confirmDialogTitle'),
  confirmDialogMessage: document.querySelector('#confirmDialogMessage'),
  toggleSidebar: document.querySelector('#toggleSidebar'),
  dirtyBar: document.querySelector('#dirtyBar'),
  dirtyState: document.querySelector('#dirtyState'),
  discardChanges: document.querySelector('#discardChanges'),
  restart: document.querySelector('#restart'),
  activeProfileName: document.querySelector('#activeProfileName'),
  activeProfileState: document.querySelector('#activeProfileState'),
  activeProfileStatus: document.querySelector('#activeProfileStatus'),
  activeProfileAddress: document.querySelector('#activeProfileAddress'),
  activeProfileTarget: document.querySelector('#activeProfileTarget'),
  activeProfileToggle: document.querySelector('#activeProfileToggle'),
  error: document.querySelector('#error'),
  logs: document.querySelector('#logs'),
};

let running = false;
let busy = false;
let pendingLogs = [];
let logFrame;
let store;
let runningProfileIds = new Set();
const profileDrafts = new Map();
let importDraft;
let parsedCurlHeaders = [];
let errorTimer;

function setDirty(nextDirty, { captureDraft = true } = {}) {
  const activeProfileId = store?.activeProfileId;
  if (activeProfileId && captureDraft && nextDirty) {
    profileDrafts.set(activeProfileId, readProfile());
  } else if (activeProfileId && !nextDirty) {
    profileDrafts.delete(activeProfileId);
  }
  elements.dirtyBar.hidden = !nextDirty;
  updateApplyAction();
  for (const profile of store?.profiles || []) {
    elements.profileList
      .querySelector(`[data-profile-id="${profile.id}"]`)
      ?.closest('.profile-item')
      .classList.toggle('has-changes', profileDrafts.has(profile.id));
  }
}

function captureActiveDraft() {
  if (!elements.dirtyBar.hidden && store?.activeProfileId) {
    profileDrafts.set(store.activeProfileId, readProfile());
  }
}

function updateApplyAction() {
  const isRunning = runningProfileIds.has(store?.activeProfileId);
  elements.restart.textContent = isRunning ? '应用并重启' : '保存配置';
  elements.restart.title = isRunning ? '保存修改并重新加载当前代理' : '仅保存当前档案，不启动代理';
}

function updateWorkspaceMeta() {
  const profile = store?.profiles.find((item) => item.id === store.activeProfileId);
  if (!profile) return;
  const config = profileDrafts.get(profile.id)?.config || profile.config;
  const isRunning = runningProfileIds.has(profile.id);
  elements.activeProfileName.textContent = profile.name;
  elements.activeProfileState.textContent = isRunning ? '运行中' : '已停止';
  elements.activeProfileStatus.classList.toggle('running', isRunning);
  elements.activeProfileAddress.textContent = `${config.host || '127.0.0.1'}:${config.port}`;
  elements.activeProfileTarget.textContent = config.target || '未设置目标服务';
  elements.activeProfileToggle.textContent = isRunning ? '停止' : '启动';
  elements.activeProfileToggle.classList.toggle('stop', isRunning);
}

function parseHttpUrl(value) {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && Boolean(url.hostname);
  } catch {
    return false;
  }
}

function setFieldError(input, errorElement, message = '') {
  input.setAttribute('aria-invalid', String(Boolean(message)));
  input.classList.toggle('invalid', Boolean(message));
  errorElement.textContent = message;
  errorElement.hidden = !message;
  return !message;
}

function validateTarget() {
  const value = elements.target.value.trim();
  const message = !value
    ? '请输入目标服务地址。'
    : !parseHttpUrl(value)
      ? '请输入完整的 HTTP 或 HTTPS 地址，例如 https://api.example.com。'
      : '';
  return setFieldError(elements.target, elements.targetError, message);
}

function validateUpstreamProxy() {
  const value = elements.upstreamProxy.value.trim();
  const message = value && !parseHttpUrl(value)
    ? '请输入完整的 HTTP 或 HTTPS 代理地址。'
    : '';
  return setFieldError(elements.upstreamProxy, elements.upstreamProxyError, message);
}

function validatePort() {
  const value = Number(elements.port.value);
  const conflict = store?.profiles.find((profile) => {
    const config = profileDrafts.get(profile.id)?.config || profile.config;
    return profile.id !== store.activeProfileId && config.port === value;
  });
  let message = '';
  if (!Number.isInteger(value) || value < 1024 || value > 65535) {
    message = '端口必须是 1024–65535 之间的整数。';
  } else if (conflict) {
    message = `端口 ${value} 已由“${conflict.name}”使用。`;
  }
  return setFieldError(elements.port, elements.portError, message);
}

function validatePaths() {
  const rows = [...elements.paths.querySelectorAll('.path-row')];
  const populated = rows.filter((row) => row.querySelector('.path-value').value.trim());
  elements.pathsError.textContent = populated.length ? '' : '至少需要一条代理路径。';
  elements.pathsError.hidden = Boolean(populated.length);
  let valid = Boolean(populated.length);
  for (const row of rows) {
    const input = row.querySelector('.path-value');
    const error = row.querySelector('.row-error');
    const value = input.value.trim();
    const message = value && !value.startsWith('/') ? '代理路径必须以 / 开头。' : '';
    valid = setFieldError(input, error, message) && valid;
  }
  return valid;
}

function validatePathRewrites() {
  let valid = true;
  for (const row of elements.pathRewrite.querySelectorAll('.path-rewrite-row')) {
    const input = row.querySelector('.rewrite-pattern');
    const error = row.querySelector('.row-error');
    const pattern = input.value.trim();
    let message = '';
    if (pattern) {
      try {
        new RegExp(pattern);
      } catch {
        message = '请输入有效的正则表达式。';
      }
    }
    valid = setFieldError(input, error, message) && valid;
  }
  return valid;
}

function validateProfile({ focus = false } = {}) {
  const valid = [
    validateTarget(),
    validateUpstreamProxy(),
    validatePort(),
    validatePaths(),
    validatePathRewrites(),
  ].every(Boolean);
  if (!valid && focus) {
    document.querySelector('.profile-content [aria-invalid="true"]')?.focus();
  }
  return valid;
}

async function removeConfigRow(row, title, message) {
  const hasContent = [...row.querySelectorAll('input')].some((input) => input.value.trim());
  if (hasContent && !(await confirmDelete(title, message))) return;
  row.remove();
  setDirty(true);
  validatePaths();
  validatePathRewrites();
}

function confirmDelete(title, message) {
  return new Promise((resolve) => {
    elements.confirmDialogTitle.textContent = title;
    elements.confirmDialogMessage.textContent = message;
    elements.confirmDialog.addEventListener('close', () => resolve(elements.confirmDialog.returnValue === 'default'), { once: true });
    elements.confirmDialog.showModal();
  });
}

function portConflict(port) {
  return store.profiles.find((profile) => profile.config.port === Number(port));
}

function validateDialogPort(input, error, button) {
  const port = Number(input.value);
  const conflict = Number.isInteger(port) && portConflict(port);
  if (conflict) {
    error.textContent = `端口 ${port} 已由“${conflict.name}”使用，请修改端口。`;
    error.hidden = false;
  } else {
    error.hidden = true;
  }
  button.disabled = Boolean(conflict) || !input.validity.valid;
  return !conflict && input.validity.valid;
}

function addHeader(name = '', value = '') {
  const row = document.querySelector('#headerRow').content.firstElementChild.cloneNode(true);
  row.querySelector('.header-name').value = name;
  row.querySelector('.header-value').value = value;
  row.querySelector('.remove').addEventListener('click', async () => {
    await removeConfigRow(row, '删除响应头？', '将从当前档案移除此响应头。');
  });
  elements.headers.append(row);
}

function isSensitiveRequestHeader(name) {
  return ['authorization', 'cookie', 'proxy-authorization'].includes(name.toLowerCase());
}

function renderCurlPreview() {
  const command = elements.curlInput.value.trim();
  parsedCurlHeaders = [];
  elements.curlPreviewList.replaceChildren();
  elements.curlPreview.hidden = true;
  elements.curlImportError.hidden = true;
  elements.confirmCurlImport.disabled = true;
  elements.confirmCurlImport.textContent = '导入所选请求头';
  if (!command) return;

  try {
    parsedCurlHeaders = window.proxyCurlParser.parseCurlHeaders(command);
  } catch (error) {
    elements.curlImportError.textContent = error.message;
    elements.curlImportError.hidden = false;
    return;
  }

  if (!parsedCurlHeaders.length) {
    elements.curlImportError.textContent = '没有识别到 -H、--header、-b 或 --cookie 请求头参数。';
    elements.curlImportError.hidden = false;
    return;
  }

  const discouragedHeaders = new Set(['host', 'content-length', 'connection', 'accept-encoding']);
  const fragment = document.createDocumentFragment();
  parsedCurlHeaders.forEach((header, index) => {
    const label = document.createElement('label');
    label.className = 'curl-preview-row';
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.value = String(index);
    checkbox.checked = !discouragedHeaders.has(header.name.toLowerCase());
    const content = document.createElement('span');
    content.className = 'curl-preview-content';
    const name = document.createElement('strong');
    name.textContent = header.name;
    const value = document.createElement('code');
    value.textContent = isSensitiveRequestHeader(header.name) ? '••••••••' : header.value;
    content.append(name, value);
    label.append(checkbox, content);
    if (isSensitiveRequestHeader(header.name)) {
      const secure = document.createElement('span');
      secure.className = 'secure-badge preview-secure-badge';
      secure.textContent = '安全存储';
      label.append(secure);
    }
    fragment.append(label);
  });
  elements.curlPreviewList.append(fragment);
  elements.curlPreviewCount.textContent = `${parsedCurlHeaders.length} 个请求头`;
  elements.curlPreview.hidden = false;
  updateCurlImportAction();
}

function updateCurlImportAction() {
  const selected = elements.curlPreviewList.querySelectorAll('input:checked').length;
  elements.confirmCurlImport.disabled = selected === 0;
  elements.confirmCurlImport.textContent = selected ? `导入所选请求头（${selected}）` : '导入所选请求头';
}

function importSelectedCurlHeaders() {
  const selectedHeaders = [...elements.curlPreviewList.querySelectorAll('input:checked')]
    .map((checkbox) => parsedCurlHeaders[Number(checkbox.value)])
    .filter(Boolean);
  for (const header of selectedHeaders) {
    const existingRow = [...elements.requestHeaders.querySelectorAll('.request-header-row')]
      .find((row) => row.querySelector('.header-name').value.trim().toLowerCase() === header.name.toLowerCase());
    if (existingRow) {
      existingRow.querySelector('.header-name').value = header.name;
      existingRow.querySelector('.header-value').value = header.value;
      existingRow.querySelector('.header-name').dispatchEvent(new Event('input', { bubbles: true }));
    } else {
      addRequestHeader(header.name, header.value);
    }
  }
  setDirty(true);
  elements.importCurlDialog.close();
}

function addRequestHeader(name = '', value = '', secure = false) {
  const row = document.querySelector('#requestHeaderRow').content.firstElementChild.cloneNode(true);
  row.querySelector('.header-name').value = name;
  row.querySelector('.header-value').value = value;
  const storedHeaderName = secure ? name.toLowerCase() : '';
  const updateSecurityState = () => {
    const currentName = row.querySelector('.header-name').value.trim();
    const sensitive = isSensitiveRequestHeader(currentName);
    const hasStoredValue = sensitive && currentName.toLowerCase() === storedHeaderName;
    row.dataset.secure = String(sensitive);
    const badge = row.querySelector('.secure-badge');
    badge.hidden = !sensitive;
    badge.textContent = store?.secureStorageAvailable === false ? '安全存储不可用' : '安全存储';
    const valueInput = row.querySelector('.header-value');
    if (hasStoredValue && !valueInput.value) {
      valueInput.placeholder = '已安全保存；留空保持，输入新值可替换';
    } else {
      valueInput.placeholder = sensitive ? '输入敏感值，将安全保存' : 'value';
    }
  };
  row.dataset.secure = String(secure || isSensitiveRequestHeader(name));
  updateSecurityState();
  row.querySelector('.header-name').addEventListener('input', () => {
    updateSecurityState();
  });
  row.querySelector('.remove').addEventListener('click', async () => {
    await removeConfigRow(row, '删除请求头？', '将从当前档案移除此请求头。');
  });
  elements.requestHeaders.append(row);
}

function addPath(value = '') {
  const row = document.querySelector('#pathRow').content.firstElementChild.cloneNode(true);
  row.querySelector('.path-value').value = value;
  row.querySelector('.remove').addEventListener('click', async () => {
    await removeConfigRow(row, '删除代理路径？', '将从当前档案移除此路径规则。');
  });
  elements.paths.append(row);
  validatePaths();
}

function addPathRewrite(pattern = '', replacement = '') {
  const row = document.querySelector('#pathRewriteRow').content.firstElementChild.cloneNode(true);
  row.querySelector('.rewrite-pattern').value = pattern;
  row.querySelector('.rewrite-replacement').value = replacement;
  row.querySelector('.remove').addEventListener('click', async () => {
    await removeConfigRow(row, '删除路径重写规则？', '将从当前档案移除这条路径替换规则。');
  });
  elements.pathRewrite.append(row);
  validatePathRewrites();
}

function renderDefaultHeaders(headers) {
  const fragment = document.createDocumentFragment();
  for (const [name, value] of Object.entries(headers)) {
    const row = document.createElement('div');
    row.className = 'default-header-row';
    const key = document.createElement('code');
    key.textContent = name;
    const content = document.createElement('span');
    content.textContent = value;
    row.append(key, content);
    fragment.append(row);
  }
  elements.defaultHeaders.replaceChildren(fragment);
}

function readConfig() {
  const responseHeaders = {};
  for (const row of elements.headers.querySelectorAll('.header-row')) {
    const name = row.querySelector('.header-name').value.trim();
    const value = row.querySelector('.header-value').value;
    if (name) responseHeaders[name] = value;
  }
  const paths = [...elements.paths.querySelectorAll('.path-value')]
    .map((input) => input.value.trim())
    .filter(Boolean);
  const pathRewrite = {};
  for (const row of elements.pathRewrite.querySelectorAll('.path-rewrite-row')) {
    const pattern = row.querySelector('.rewrite-pattern').value.trim();
    if (pattern) pathRewrite[pattern] = row.querySelector('.rewrite-replacement').value;
  }
  const requestHeaders = {};
  const secureRequestHeaderNames = [];
  for (const row of elements.requestHeaders.querySelectorAll('.request-header-row')) {
    const name = row.querySelector('.header-name').value.trim();
    const value = row.querySelector('.header-value').value;
    if (!name) continue;
    requestHeaders[name] = value;
    if (row.dataset.secure === 'true' || isSensitiveRequestHeader(name)) secureRequestHeaderNames.push(name);
  }
  return {
    target: elements.target.value.trim(),
    upstreamProxy: elements.upstreamProxy.value.trim(),
    host: '127.0.0.1',
    port: Number(elements.port.value),
    paths,
    pathRewrite,
    requestHeaders,
    responseHeaders,
  };
}

function readProfile() {
  return {
    id: store.activeProfileId,
    name: store.profiles.find((profile) => profile.id === store.activeProfileId).name,
    config: readConfig(),
    secureRequestHeaderNames: [...elements.requestHeaders.querySelectorAll('.request-header-row')]
      .filter((row) => row.dataset.secure === 'true' || isSensitiveRequestHeader(row.querySelector('.header-name').value.trim()))
      .map((row) => row.querySelector('.header-name').value.trim())
      .filter(Boolean),
  };
}

function fillConfig(config) {
  elements.target.value = config.target;
  elements.upstreamProxy.value = config.upstreamProxy || '';
  elements.host.value = config.host;
  elements.port.value = config.port;
  elements.paths.replaceChildren();
  for (const path of config.paths || []) addPath(path);
  elements.pathRewrite.replaceChildren();
  for (const [pattern, replacement] of Object.entries(config.pathRewrite || {})) {
    addPathRewrite(pattern, replacement);
  }
  elements.headers.replaceChildren();
  for (const [name, value] of Object.entries(config.responseHeaders || {})) addHeader(name, value);
  elements.requestHeaders.replaceChildren();
  for (const [name, value] of Object.entries(config.requestHeaders || {})) addRequestHeader(name, value);
}

function renderProfiles(nextStore) {
  store = nextStore;
  const profileItems = document.createDocumentFragment();
  for (const profile of store.profiles) {
    const item = document.createElement('div');
    item.className = `profile-item${profile.id === store.activeProfileId ? ' active' : ''}${profileDrafts.has(profile.id) ? ' has-changes' : ''}`;
    const button = document.createElement('div');
    button.className = 'profile-select';
    button.dataset.profileId = profile.id;
    button.tabIndex = 0;
    button.setAttribute('role', 'button');
    button.setAttribute('aria-label', `选择档案 ${profile.name}`);
    const statusDot = document.createElement('span');
    statusDot.className = 'profile-status-dot';
    statusDot.setAttribute('aria-hidden', 'true');
    const title = document.createElement('b');
    title.textContent = profile.name;
    button.append(statusDot, title);
    button.addEventListener('click', () => selectProfile(profile.id));
    button.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        selectProfile(profile.id);
      }
    });
    button.addEventListener('dblclick', (event) => {
      event.preventDefault();
      event.stopPropagation();
      beginProfileRename(profile.id);
    });
    const controls = document.createElement('div');
    controls.className = 'profile-item-actions';
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'profile-item-action toggle-profile';
    const isRunning = runningProfileIds.has(profile.id);
    toggle.textContent = isRunning ? '■' : '▶';
    toggle.title = isRunning ? '停止代理' : '启动代理';
    toggle.setAttribute('aria-label', `${isRunning ? '停止' : '启动'} ${profile.name}`);
    toggle.addEventListener('click', (event) => {
      event.stopPropagation();
      toggleProfile(profile.id);
    });
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'profile-item-action delete-profile';
    remove.textContent = '×';
    remove.title = '删除档案';
    remove.setAttribute('aria-label', `删除 ${profile.name}`);
    remove.addEventListener('click', (event) => {
      event.stopPropagation();
      deleteProfileById(profile.id);
    });
    controls.append(toggle, remove);
    item.append(button, controls);
    profileItems.append(item);
  }
  elements.profileList.replaceChildren(profileItems);
  const profile = store.profiles.find((item) => item.id === store.activeProfileId);
  const draft = profileDrafts.get(profile.id);
  const displayedProfile = draft || profile;
  fillConfig(displayedProfile.config);
  for (const name of displayedProfile.secureRequestHeaderNames || []) {
    addRequestHeader(name, '', true);
  }
  setDirty(Boolean(draft), { captureDraft: false });
  updateWorkspaceMeta();
  validateProfile();
}

function beginProfileRename(id) {
  const button = elements.profileList.querySelector(`[data-profile-id="${id}"]`);
  const title = button.querySelector('b');
  if (title.isContentEditable) return;
  const originalName = title.textContent;
  title.classList.add('profile-name-editing');
  title.contentEditable = 'true';
  title.setAttribute('aria-label', '档案名称');
  title.focus();
  const selection = window.getSelection();
  const range = document.createRange();
  range.selectNodeContents(title);
  selection.removeAllRanges();
  selection.addRange(range);

  let completed = false;
  const finish = async (save) => {
    if (completed) return;
    completed = true;
    const name = title.textContent.trim();
    title.contentEditable = 'false';
    title.classList.remove('profile-name-editing');
    if (!save || name === originalName) {
      title.textContent = originalName;
      return;
    }
    if (!name) {
      title.textContent = originalName;
      showError('配置档案名称不能为空');
      return;
    }
    try {
      const nextStore = await window.proxyAPI.renameProfile(id, name);
      renderProfiles(nextStore);
    } catch (error) {
      title.textContent = originalName;
      showError(error);
    }
  };
  title.addEventListener('click', (event) => event.stopPropagation());
  title.addEventListener('keydown', (event) => {
    event.stopPropagation();
    if (event.key === 'Enter') {
      event.preventDefault();
      finish(true);
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      finish(false);
    }
  });
  title.addEventListener('blur', () => finish(true));
}

function renderStatus(status) {
  runningProfileIds = new Set(status.runningProfileIds || []);
  running = runningProfileIds.has(store?.activeProfileId);
  updateApplyAction();
  updateWorkspaceMeta();
  for (const profile of store?.profiles || []) {
    const button = elements.profileList.querySelector(`[data-profile-id="${profile.id}"]`);
    if (!button) continue;
    const isRunning = runningProfileIds.has(profile.id);
    button.closest('.profile-item').classList.toggle('running', isRunning);
    const toggle = button.closest('.profile-item').querySelector('.toggle-profile');
    toggle.textContent = isRunning ? '■' : '▶';
    toggle.title = isRunning ? '停止代理' : '启动代理';
    toggle.setAttribute('aria-label', `${isRunning ? '停止' : '启动'} ${profile.name}`);
  }
}

function renderLogBatch() {
  logFrame = undefined;
  if (!pendingLogs.length) return;
  if (elements.logs.querySelector('.empty')) elements.logs.replaceChildren();
  const fragment = document.createDocumentFragment();
  for (const entry of pendingLogs.splice(0)) {
    const row = document.createElement('div');
    row.className = `log ${entry.level}`;
    const time = document.createElement('time');
    time.textContent = new Date(entry.timestamp).toLocaleTimeString();
    const message = document.createElement('span');
    message.textContent = entry.message;
    row.append(time, message);
    fragment.append(row);
  }
  elements.logs.append(fragment);
  while (elements.logs.childElementCount > 500) elements.logs.firstElementChild.remove();
  elements.logs.scrollTop = elements.logs.scrollHeight;
}

function queueLog(entry) {
  pendingLogs.push(entry);
  if (!logFrame) logFrame = requestAnimationFrame(renderLogBatch);
}

function showError(error) {
  clearTimeout(errorTimer);
  elements.error.textContent = error?.message || String(error);
  elements.error.hidden = false;
  errorTimer = setTimeout(() => {
    elements.error.hidden = true;
  }, 6000);
}

function clearError() {
  clearTimeout(errorTimer);
  elements.error.hidden = true;
}

async function operate(action) {
  if (busy) return;
  busy = true;
  clearError();
  elements.restart.disabled = true;
  elements.discardChanges.disabled = true;
  try {
    renderStatus(await action());
  } catch (error) {
    showError(error);
  } finally {
    busy = false;
    elements.restart.disabled = false;
    elements.discardChanges.disabled = false;
  }
}

document.querySelector('#addHeader').addEventListener('click', () => {
  addHeader();
  setDirty(true);
});
document.querySelector('#addRequestHeader').addEventListener('click', () => {
  addRequestHeader();
  setDirty(true);
});
document.querySelector('#importCurl').addEventListener('click', () => {
  elements.curlInput.value = '';
  parsedCurlHeaders = [];
  elements.curlPreviewList.replaceChildren();
  elements.curlPreview.hidden = true;
  elements.curlImportError.hidden = true;
  elements.confirmCurlImport.disabled = true;
  elements.confirmCurlImport.textContent = '导入所选请求头';
  elements.curlPreviewCount.textContent = '';
  elements.importCurlDialog.showModal();
  elements.curlInput.focus();
});
elements.curlInput.addEventListener('input', renderCurlPreview);
elements.curlPreviewList.addEventListener('change', updateCurlImportAction);
elements.confirmCurlImport.addEventListener('click', (event) => {
  event.preventDefault();
  importSelectedCurlHeaders();
});
document.querySelector('#addPath').addEventListener('click', () => {
  addPath();
  setDirty(true);
});
document.querySelector('#addPathRewrite').addEventListener('click', () => {
  addPathRewrite();
  setDirty(true);
});
document.querySelector('.profile-panel').addEventListener('input', (event) => {
  setDirty(true);
  updateWorkspaceMeta();
  if (event.target === elements.target) validateTarget();
  if (event.target === elements.upstreamProxy) validateUpstreamProxy();
  if (event.target === elements.port) validatePort();
  if (event.target.matches('.path-value')) validatePaths();
  if (event.target.matches('.rewrite-pattern')) validatePathRewrites();
});
document.querySelector('.profile-panel').addEventListener('change', (event) => {
  setDirty(true);
  updateWorkspaceMeta();
  if (event.target.matches('#target, #upstreamProxy, #port, .path-value, .rewrite-pattern')) {
    validateProfile();
  }
});
elements.toggleDefaultHeaders.addEventListener('click', () => {
  const expanded = elements.toggleDefaultHeaders.getAttribute('aria-expanded') === 'true';
  elements.toggleDefaultHeaders.setAttribute('aria-expanded', String(!expanded));
  elements.toggleDefaultHeaders.textContent = expanded ? '+ 展开' : '- 收起';
  elements.defaultHeaders.hidden = expanded;
});
document.querySelector('#clearLogs').addEventListener('click', () => {
  confirmDelete('清空请求日志？', '仅清空当前界面显示的日志。').then((confirmed) => {
    if (!confirmed) return;
    pendingLogs = [];
    elements.logs.innerHTML = '<div class="empty">暂无请求</div>';
  });
});
elements.restart.addEventListener('click', () => {
  if (!validateProfile({ focus: true })) return;
  operate(async () => {
    if (running) {
      const result = await window.proxyAPI.restart(readProfile());
      profileDrafts.delete(result.store.activeProfileId);
      renderProfiles(result.store);
      return result.status;
    }
    const nextStore = await window.proxyAPI.saveProfile(readProfile());
    profileDrafts.delete(nextStore.activeProfileId);
    renderProfiles(nextStore);
    return { runningProfileIds: [...runningProfileIds] };
  });
});
elements.discardChanges.addEventListener('click', async () => {
  if (!(await confirmDelete('放弃未保存改动？', '当前表单将恢复到最近一次保存的内容。'))) return;
  profileDrafts.delete(store.activeProfileId);
  renderProfiles(store);
});
async function selectProfile(id) {
  if (id === store.activeProfileId) return;
  captureActiveDraft();
  await operate(async () => {
    const result = await window.proxyAPI.selectProfile(id);
    renderProfiles(result.store);
    return result.status;
  });
}

async function toggleProfile(id) {
  await operate(async () => {
    captureActiveDraft();
    if (id !== store.activeProfileId) {
      const selected = await window.proxyAPI.selectProfile(id);
      renderProfiles(selected.store);
      renderStatus(selected.status);
    }
    if (!runningProfileIds.has(id) && !validateProfile({ focus: true })) {
      throw new Error('请先修正配置中的错误。');
    }
    if (!runningProfileIds.has(id) && !elements.dirtyBar.hidden) {
      store = await window.proxyAPI.saveProfile(readProfile());
      profileDrafts.delete(id);
      renderProfiles(store);
    }
    const status = await window.proxyAPI.toggleProfile(id);
    renderStatus(status);
    return status;
  });
}

document.querySelector('#newProfile').addEventListener('click', () => {
  elements.newProfileName.value = '';
  const usedPorts = new Set(store.profiles.map((profile) => profile.config.port));
  let nextPort = 5003;
  while (usedPorts.has(nextPort)) nextPort += 1;
  elements.newProfilePort.value = nextPort;
  elements.newProfileError.hidden = true;
  validateDialogPort(elements.newProfilePort, elements.newProfileError, elements.confirmNewProfile);
  elements.newProfileDialog.showModal();
  elements.newProfileName.focus();
});
document.querySelector('#exportProfile').addEventListener('click', async () => {
  try {
    await window.proxyAPI.exportProfile(store.activeProfileId);
  } catch (error) {
    showError(error);
  }
});
document.querySelector('#importProfile').addEventListener('click', async () => {
  try {
    importDraft = await window.proxyAPI.prepareProfileImport();
    if (!importDraft) return;
    elements.importProfileName.value = importDraft.name;
    elements.importProfilePort.value = importDraft.port;
    elements.importProfileSummary.textContent = `目标服务：${importDraft.target}`;
    validateDialogPort(elements.importProfilePort, elements.importProfileError, elements.confirmImportProfile);
    elements.importProfileDialog.showModal();
  } catch (error) {
    showError(error);
  }
});
elements.confirmImportProfile.addEventListener('click', async (event) => {
  if (!elements.importProfileName.reportValidity() || !elements.importProfilePort.reportValidity()) {
    event.preventDefault();
    return;
  }
  event.preventDefault();
  try {
    const result = await window.proxyAPI.confirmProfileImport({
      token: importDraft.token,
      name: elements.importProfileName.value.trim(),
      port: Number(elements.importProfilePort.value),
    });
    elements.importProfileDialog.close();
    renderProfiles(result.store);
    renderStatus(result.status);
  } catch (error) {
    elements.importProfileError.textContent = error?.message || String(error);
    elements.importProfileError.hidden = false;
  }
});
elements.confirmNewProfile.addEventListener('click', (event) => {
  if (!elements.newProfileName.reportValidity() || !elements.newProfilePort.reportValidity()) {
    event.preventDefault();
    return;
  }
  event.preventDefault();
  const name = elements.newProfileName.value.trim();
  const port = Number(elements.newProfilePort.value);
  elements.newProfileDialog.close();
  operate(async () => {
    const result = await window.proxyAPI.createProfile({ name, port });
    renderProfiles(result.store);
    return result.status;
  });
});
elements.newProfilePort.addEventListener('input', () =>
  validateDialogPort(elements.newProfilePort, elements.newProfileError, elements.confirmNewProfile),
);
elements.importProfilePort.addEventListener('input', () =>
  validateDialogPort(elements.importProfilePort, elements.importProfileError, elements.confirmImportProfile),
);
async function deleteProfileById(id) {
  const profile = store.profiles.find((item) => item.id === id);
  if (store.profiles.length === 1) {
    showError('至少保留一个配置档案');
    return;
  }
  if (!(await confirmDelete('删除配置档案？', `“${profile.name}”及其安全请求头将被永久删除。`))) return;
  await operate(async () => {
    const result = await window.proxyAPI.deleteProfile(id);
    profileDrafts.delete(id);
    renderProfiles(result.store);
    return result.status;
  });
}

elements.toggleSidebar.addEventListener('click', () => {
  document.body.classList.toggle('sidebar-collapsed');
  const collapsed = document.body.classList.contains('sidebar-collapsed');
  elements.toggleSidebar.textContent = collapsed ? '›' : '‹';
  elements.toggleSidebar.setAttribute('aria-label', collapsed ? '展开侧栏' : '折叠侧栏');
});
elements.activeProfileToggle.addEventListener('click', () => toggleProfile(store.activeProfileId));
window.proxyAPI.onLog(queueLog);
window.proxyAPI.onStatus(renderStatus);
window.proxyAPI.onTrayToggle?.((id) => toggleProfile(id));
window.proxyAPI.onTrayOpenProfile?.((id) => selectProfile(id));
window.addEventListener('proxy:bridge-error', (event) => showError(event.detail));

Promise.resolve(window.proxyAPI.eventsReady?.())
  .then(() => window.proxyAPI.bootstrap())
  .then(({ store: initialStore, status, logs, defaults }) => {
    renderProfiles(initialStore);
    renderDefaultHeaders(defaults.responseHeaders);
    renderStatus(status);
    logs.forEach(queueLog);
  })
  .catch(showError);
