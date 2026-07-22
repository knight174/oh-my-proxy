// This bridge exposes Tauri commands and events to the renderer.
(() => {
  const tauri = window.__TAURI__;
  if (!tauri?.core?.invoke) return;

  const invoke = tauri.core.invoke;
  const pendingSubscriptions = [];
  const subscribe = (event, callback) => {
    if (typeof tauri.event?.listen !== 'function') {
      const error = new Error('Tauri 事件接口不可用');
      console.error(error);
      window.dispatchEvent(new CustomEvent('proxy:bridge-error', { detail: error }));
      return () => {};
    }

    let unlisten = () => {};
    const ready = tauri.event.listen(event, ({ payload }) => callback(payload))
      .then((dispose) => {
        unlisten = dispose;
      })
      .catch((error) => {
        console.error(`订阅 Tauri 事件 ${event} 失败`, error);
        window.dispatchEvent(new CustomEvent('proxy:bridge-error', { detail: error }));
      });
    pendingSubscriptions.push(ready);
    return () => unlisten();
  };

  window.proxyAPI = {
    bootstrap: () => invoke('app_bootstrap'),
    start: (profile) => invoke('proxy_start', { profile }),
    stop: (id) => invoke('proxy_stop', { id }),
    restart: (profile) => invoke('proxy_restart', { profile }),
    saveProfile: (profile) => invoke('profiles_save', { profile }),
    createProfile: ({ name, port }) => invoke('profiles_create', { name, port }),
    selectProfile: (id) => invoke('profiles_select', { id }),
    deleteProfile: (id) => invoke('profiles_delete', { id }),
    toggleProfile: (id) => invoke('profiles_toggle', { id }),
    renameProfile: (id, name) => invoke('profiles_rename', { id, name }),
    exportProfile: (id) => invoke('profiles_export', { id }),
    prepareProfileImport: () => invoke('profiles_import_prepare'),
    confirmProfileImport: (draft) => invoke('profiles_import_confirm', { draft }),
    eventsReady: () => Promise.all(pendingSubscriptions),
    onLog: (callback) => subscribe('proxy:log', callback),
    onStatus: (callback) => subscribe('proxy:status', callback),
    onTrayToggle: (callback) => subscribe('proxy:tray-toggle', callback),
    onTrayOpenProfile: (callback) => subscribe('proxy:tray-open-profile', callback),
  };
})();
