const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  openPdfDialog: () => ipcRenderer.invoke('dialog:open-pdf'),
  readPdfFile: (filePath) => ipcRenderer.invoke('file:read-pdf', filePath),
  readPdfRange: (filePath, begin, end) =>
    ipcRenderer.invoke('file:read-pdf-range', filePath, begin, end),
  consumePendingPdf: () => ipcRenderer.invoke('file:consume-pending-pdf'),
  getSamplePdfs: () => ipcRenderer.invoke('file:list-workspace-pdfs'),
  recognizeImage: (payload) => ipcRenderer.invoke('ocr:recognize', payload),
  recognizeSearchPage: (payload) => ipcRenderer.invoke('ocr:recognize-search-page', payload),
  cancelOcr: (requestId) => ipcRenderer.invoke('ocr:cancel', requestId),
  getOcrConfig: () => ipcRenderer.invoke('ocr:get-config'),
  saveOcrConfig: (config) => ipcRenderer.invoke('ocr:save-config', config),
  writeClipboardText: (text) => ipcRenderer.invoke('clipboard:write-text', text),
  openExternalUrl: (url) => ipcRenderer.invoke('shell:open-external', url),
  savePdf: (payload) => ipcRenderer.invoke('pdf:save', payload),
  savePdfAs: (payload) => ipcRenderer.invoke('pdf:save-as', payload),
  windowControl: (action) => ipcRenderer.invoke('window:control', action),
  getWindowState: () => ipcRenderer.invoke('window:get-state'),
  setHasDocument: (hasDoc) => ipcRenderer.send('window:set-has-doc', Boolean(hasDoc)),
  getPathForFile: (file) => webUtils.getPathForFile(file),
  onExternalPdfOpen: (callback) => {
    const handler = (_event, filePath) => callback(filePath);
    ipcRenderer.on('file:open-external-pdf', handler);
    return () => ipcRenderer.removeListener('file:open-external-pdf', handler);
  },
  onWindowStateChange: (callback) => {
    const handler = (_event, state) => callback(state);
    ipcRenderer.on('window:state-changed', handler);
    return () => ipcRenderer.removeListener('window:state-changed', handler);
  },
});
