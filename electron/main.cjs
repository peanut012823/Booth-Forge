const { app, BrowserWindow, ipcMain, dialog, shell, screen } = require('electron');
const https = require('node:https');
const selfsigned = require('selfsigned');
const os = require('node:os');
const crypto = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs/promises');

let mainWindow;
let guestWindow;
let lanServer;
const sharedPhotos = new Map();
const LAN_PORT = 4318;
let latestPhoneFrame = '';
const isDev = !app.isPackaged;


function getLanAddress() {
  const interfaces = os.networkInterfaces();
  for (const entries of Object.values(interfaces)) {
    for (const item of entries || []) {
      if (item.family === 'IPv4' && !item.internal && !item.address.startsWith('169.254.')) return item.address;
    }
  }
  return '127.0.0.1';
}
function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}
async function startLanServer() {
  const altNames = [{ type: 2, value: 'localhost' }, { type: 7, ip: '127.0.0.1' }];
  for (const entries of Object.values(os.networkInterfaces())) for (const item of entries || []) { if (item.family === 'IPv4' && !item.internal && !item.address.startsWith('169.254.')) altNames.push({ type: 7, ip: item.address }); }
  const certPair = await selfsigned.generate([{ name: 'commonName', value: 'BoothForge Local Camera' }], { days: 3650, keySize: 2048, extensions: [{ name: 'subjectAltName', altNames }] });
  lanServer = https.createServer({ key: certPair.private, cert: certPair.cert }, async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'OPTIONS') { res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' }); return res.end(); }
    if (req.method === 'GET' && url.pathname === '/phone') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(phonePage());
    }
    if (req.method === 'POST' && url.pathname === '/api/phone-frame') {
      let body = ''; req.setEncoding('utf8');
      req.on('data', chunk => { body += chunk; if (body.length > 2 * 1024 * 1024) req.destroy(); });
      req.on('end', () => { try { const parsed = JSON.parse(body); if (typeof parsed.dataUrl !== 'string' || !/^data:image\/(jpeg|webp|png);base64,/.test(parsed.dataUrl)) return sendJson(res, 400, { error: 'Invalid camera frame.' }); latestPhoneFrame = parsed.dataUrl; if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('booth:phone-frame', latestPhoneFrame); sendJson(res, 200, { ok: true }); } catch { sendJson(res, 400, { error: 'Invalid camera frame.' }); } });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/phone-capture') {
      let body = ''; req.setEncoding('utf8');
      req.on('data', chunk => { body += chunk; if (body.length > 24 * 1024 * 1024) req.destroy(); });
      req.on('end', () => {
        try {
          const parsed = JSON.parse(body);
          if (typeof parsed.dataUrl !== 'string' || !/^data:image\/(png|jpeg|webp);base64,/.test(parsed.dataUrl)) return sendJson(res, 400, { error: 'Please send a photo image.' });
          if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('booth:phone-photo', parsed.dataUrl);
          sendJson(res, 200, { ok: true, message: 'Photo sent to BoothForge.' });
        } catch { sendJson(res, 400, { error: 'Invalid upload.' }); }
      });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/publish') {
      let body = ''; req.setEncoding('utf8');
      req.on('data', chunk => { body += chunk; if (body.length > 128 * 1024 * 1024) req.destroy(); });
      req.on('end', () => {
        try {
          const parsed = JSON.parse(body);
          if (typeof parsed.dataUrl !== 'string' || !parsed.dataUrl.startsWith('data:image/png;base64,')) return sendJson(res, 400, { error: 'Invalid photo.' });
          const rawPhotos = Array.isArray(parsed.rawPhotos) ? parsed.rawPhotos.filter((photo) => typeof photo === 'string' && /^data:image\/png;base64,/.test(photo)).slice(0, 12) : [];
          const id = crypto.randomBytes(8).toString('hex');
          sharedPhotos.set(id, { framed: parsed.dataUrl, rawPhotos });
          sendJson(res, 200, { id, url: `https://${getLanAddress()}:${LAN_PORT}/guest/${id}` });
        } catch { sendJson(res, 400, { error: 'Invalid request.' }); }
      });
      return;
    }
    const guestMatch = url.pathname.match(/^\/guest\/([a-f0-9]+)$/);
    if (req.method === 'GET' && guestMatch) {
      const shared = sharedPhotos.get(guestMatch[1]);
      if (!shared) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('This photo link is unavailable.'); }
      const framed = typeof shared === 'string' ? shared : shared.framed;
      const raw = typeof shared === 'string' ? [] : (shared.rawPhotos || []);
      const framedImage = framed.replace(/^data:image\/png;base64,/, '');
      const rawCards = raw.map((photo, index) => { const encoded = String(photo).replace(/^data:image\/png;base64,/, ''); return `<section><h2>Original photo ${index + 1}</h2><img alt="Original unframed photo ${index + 1}" src="data:image/png;base64,${encoded}"><a download="boothforge-raw-${index + 1}.png" href="data:image/png;base64,${encoded}">Download original ${index + 1}</a></section>`; }).join('');
      const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><meta charset="utf-8"><title>Your BoothForge photos</title><style>body{margin:0;background:#111118;color:#f5f3fa;font:16px system-ui;padding:20px;box-sizing:border-box}.card{max-width:650px;margin:0 auto;text-align:center;background:#1c1b24;border:1px solid #383441;border-radius:22px;padding:20px;box-sizing:border-box}img{width:100%;height:auto;border-radius:12px;display:block;margin:16px 0}a{display:block;background:#a78bfa;color:#171320;text-decoration:none;font-weight:800;padding:14px;border-radius:12px;margin:10px 0 24px}p{color:#bdb8c9;font-size:14px}section{border-top:1px solid #383441;padding-top:12px;margin-top:22px}h2{font-size:17px;text-align:left}</style></head><body><main class="card"><h1>Your BoothForge photos are ready</h1><p>Download your finished framed output and every original photo.</p><h2>Finished framed output</h2><img alt="Finished framed photo booth output" src="data:image/png;base64,${framedImage}"><a download="boothforge-framed.png" href="data:image/png;base64,${framedImage}">Download framed photo</a>${rawCards}<p>On some phones, long-press an image and choose Save Image if the download does not start.</p></main></body></html>`;
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); return res.end(html);
    }
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Not found');
  });
  lanServer.on('error', (error) => console.error('BoothForge local sharing server:', error.message));
  lanServer.listen(LAN_PORT, '0.0.0.0');
}
function phonePage() {
  return `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1"><meta charset="utf-8"><meta name="theme-color" content="#111118"><title>BoothForge Phone Webcam</title><style>*{box-sizing:border-box}body{margin:0;background:#111118;color:#f6f3fb;font:16px system-ui;padding:18px}.card{max-width:560px;margin:0 auto;background:#1c1b24;border:1px solid #383441;border-radius:22px;padding:20px}h1{font-size:24px;margin:0 0 8px}.mark{color:#b49aff;font-weight:900;letter-spacing:2px;margin-bottom:20px}p{color:#bcb6c9;line-height:1.5}.button{display:block;width:100%;padding:15px;border:0;border-radius:12px;background:#a78bfa;color:#171320;font-weight:850;font-size:16px;text-align:center;margin-top:12px}button{cursor:pointer}video{width:100%;display:block;background:#08080b;border-radius:12px;margin-top:14px;max-height:58vh;object-fit:contain}.zoom-controls{display:flex;align-items:center;gap:10px;margin-top:12px;padding:10px;background:#292532;border-radius:10px}.zoom-controls button{border:0;border-radius:8px;background:#40394e;color:#fff;padding:10px 13px;font-size:18px}.zoom-controls input{flex:1;min-width:60px;accent-color:#a78bfa}.zoom-controls strong{min-width:42px;text-align:center;font-size:13px}.status{margin-top:14px;padding:12px;border-radius:10px;background:#292532;color:#d9d0f3;font-size:14px}.tip{font-size:13px}.secondary{background:#35313f;color:#f6f3fb}</style></head><body><main class="card"><div class="mark">BOOTHFORGE · WIRELESS WEBCAM</div><h1>Use your phone as a webcam</h1><p>Keep your phone and booth PC on the same Wi-Fi. Tap Connect camera and allow camera permission. Keep this page open to send a live preview to BoothForge.</p><video id="preview" autoplay muted playsinline></video><div class="zoom-controls"><button id="zoom-out" type="button" aria-label="Zoom out">−</button><input id="zoom" type="range" min="1" max="4" step="0.25" value="1" aria-label="Camera zoom"><strong id="zoom-label">1×</strong><button id="zoom-in" type="button" aria-label="Zoom in">＋</button></div><button class="button" id="connect">Connect phone camera</button><button class="button secondary" id="stop">Stop camera</button><input id="photo" type="file" accept="image/*" capture="environment" style="display:none"><label class="button secondary" for="photo">Fallback: take and send one photo</label><div class="status" id="status">Waiting to connect…</div><p class="tip">If the browser shows a certificate warning, continue only if the address exactly matches the one displayed by BoothForge and you are on your trusted private Wi-Fi. Some phones may block camera access to a locally generated certificate; if so, use the existing Take a photo workflow instead.</p><canvas id="frame" hidden></canvas></main><script>const video=document.getElementById('preview'),status=document.getElementById('status'),canvas=document.getElementById('frame'),photoInput=document.getElementById('photo');let stream=null,active=false,zoom=1;const zoomSlider=document.getElementById('zoom'),zoomLabel=document.getElementById('zoom-label');function setZoom(value){zoom=Math.max(1,Math.min(4,Number(value)||1));zoomSlider.value=String(zoom);zoomLabel.textContent=Number(zoom.toFixed(2))+'×'}zoomSlider.addEventListener('input',()=>setZoom(zoomSlider.value));document.getElementById('zoom-out').onclick=()=>setZoom(zoom-0.25);document.getElementById('zoom-in').onclick=()=>setZoom(zoom+0.25);photoInput.addEventListener('change',async()=>{const file=photoInput.files&&photoInput.files[0];if(!file)return;try{const dataUrl=await new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(r.result);r.onerror=reject;r.readAsDataURL(file)});const response=await fetch('/api/phone-capture',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({dataUrl})});if(!response.ok)throw new Error('Upload failed');status.textContent='Photo sent to BoothForge.'}catch(e){status.textContent='Could not send photo: '+e.message}photoInput.value='';});document.getElementById('connect').onclick=async()=>{try{status.textContent='Requesting camera permission…';stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'},width:{ideal:1280},height:{ideal:720}},audio:false});video.srcObject=stream;await video.play();active=true;status.textContent='Camera connected. Live frames are being sent to BoothForge.';sendFrames();}catch(e){status.textContent='Camera could not start: '+e.message+'. Check browser camera permission and the certificate warning.'}};document.getElementById('stop').onclick=()=>{active=false;if(stream)stream.getTracks().forEach(t=>t.stop());stream=null;video.srcObject=null;status.textContent='Camera stopped.'};async function sendFrames(){while(active&&stream){if(video.videoWidth){canvas.width=Math.min(video.videoWidth,960);canvas.height=Math.round(canvas.width*video.videoHeight/video.videoWidth);const sw=video.videoWidth/zoom,sh=video.videoHeight/zoom,sx=(video.videoWidth-sw)/2,sy=(video.videoHeight-sh)/2;canvas.getContext('2d').drawImage(video,sx,sy,sw,sh,0,0,canvas.width,canvas.height);try{const response=await fetch('/api/phone-frame',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({dataUrl:canvas.toDataURL('image/jpeg',0.65)})});if(!response.ok)throw new Error('Upload failed')}catch(e){status.textContent='Connection lost. Keep both devices on the same Wi-Fi.';active=false;break}}await new Promise(r=>setTimeout(r,250))}}</script></body></html>`;
}

function createGuestDisplay(displayId) {
  const displays = screen.getAllDisplays();
  const selected = displays.find((display) => String(display.id) === String(displayId)) || displays.find((display) => !display.primary) || displays[0];
  if (guestWindow && !guestWindow.isDestroyed()) { guestWindow.setBounds(selected.bounds); guestWindow.show(); guestWindow.focus(); return guestWindow; }
  guestWindow = new BrowserWindow({
    x: selected.bounds.x, y: selected.bounds.y, width: selected.bounds.width, height: selected.bounds.height,
    show: false, frame: false, autoHideMenuBar: true, backgroundColor: '#08080d',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  if (isDev) guestWindow.loadURL('http://127.0.0.1:5173/?guest-display=1');
  else guestWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'), { query: { 'guest-display': '1' } });
  guestWindow.once('ready-to-show', () => { if (guestWindow && !guestWindow.isDestroyed()) { guestWindow.show(); guestWindow.setFullScreen(true); } });
  guestWindow.on('closed', () => { guestWindow = null; });
  return guestWindow;
}

function createLayoutDesigner() {
  const win = new BrowserWindow({ width: 1500, height: 1000, minWidth: 1000, minHeight: 700, autoHideMenuBar: true, backgroundColor: '#101114', title: 'BoothForge — Full-screen Layout Designer', webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true } });
  if (isDev) win.loadURL('http://127.0.0.1:5173/?layout-editor=1');
  else win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'), { query: { 'layout-editor': '1' } });
  win.once('ready-to-show', () => { win.show(); win.maximize(); });
  return win;
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1120,
    minHeight: 720,
    backgroundColor: '#101114',
    title: 'BoothForge Photo Booth',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  if (isDev) mainWindow.loadURL('http://127.0.0.1:5173');
  else mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
}

app.whenReady().then(() => {
  startLanServer();
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('before-quit', () => { if (lanServer) lanServer.close(); if (guestWindow && !guestWindow.isDestroyed()) guestWindow.close(); });

ipcMain.handle('booth:get-save-directory', async () => app.getPath('pictures'));
ipcMain.handle('booth:save-photo', async (_event, { dataUrl, suggestedName }) => {
  const match = typeof dataUrl === 'string' && dataUrl.match(/^data:image\/(png|jpeg|webp);base64,([\s\S]+)$/);
  if (!match) throw new Error('Invalid image data. Supported formats: PNG, JPEG and WebP.');
  const extension = match[1] === 'jpeg' ? 'jpg' : match[1];
  const requested = suggestedName || `booth-${Date.now()}.${extension}`;
  const defaultName = requested.replace(/\.(png|jpe?g|webp)$/i, `.${extension}`);
  const result = await dialog.showSaveDialog(mainWindow, {
    title: 'Save photo',
    defaultPath: path.join(app.getPath('pictures'), 'BoothForge', defaultName),
    filters: [{ name: `${extension.toUpperCase()} image`, extensions: [extension] }]
  });
  if (result.canceled || !result.filePath) return { canceled: true };
  await fs.mkdir(path.dirname(result.filePath), { recursive: true });
  await fs.writeFile(result.filePath, Buffer.from(match[2], 'base64'));
  return { canceled: false, filePath: result.filePath };
});

ipcMain.handle('booth:print-photo', async (_event, { dataUrl, widthIn = 4, heightIn = 6 }) => {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) throw new Error('Invalid image data.');
  const printWindow = new BrowserWindow({
    show: false,
    width: 600,
    height: 900,
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, sandbox: true }
  });
  const pageWidth = Math.max(1, Math.min(24, Number(widthIn) || 4));
  const pageHeight = Math.max(1, Math.min(24, Number(heightIn) || 6));
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    @page { margin: 0; size: ${pageWidth}in ${pageHeight}in; }
    * { box-sizing: border-box; } html,body { margin:0; padding:0; width:${pageWidth}in; height:${pageHeight}in; background:#fff; }
    img { display:block; width:100%; height:100%; object-fit:fill; }
    @media print { html,body { width:${pageWidth}in;height:${pageHeight}in; } }
    </style></head><body><img id="photo" src="${dataUrl}"></body></html>`;
  await printWindow.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  await printWindow.webContents.executeJavaScript("new Promise(resolve => { const img = document.getElementById('photo'); if (img.complete) resolve(true); else { img.onload = () => resolve(true); img.onerror = () => resolve(false); } })");
  return await new Promise((resolve) => {
    printWindow.webContents.print({ silent: false, printBackground: true, margins: { marginType: 'none' } }, (success, failureReason) => {
      printWindow.close();
      resolve({ success, failureReason: success ? null : (failureReason || 'Print dialog did not complete.') });
    });
  });
});

ipcMain.handle('booth:open-folder', async (_event, folderPath) => {
  if (typeof folderPath !== 'string') return false;
  const result = await shell.openPath(folderPath);
  return result === '';
});


ipcMain.handle('booth:get-displays', async () => screen.getAllDisplays().map((display, index) => ({ id: String(display.id), label: `Display ${index + 1} · ${display.bounds.width}×${display.bounds.height}`, isPrimary: display.id === screen.getPrimaryDisplay().id, bounds: display.bounds })));
ipcMain.handle('booth:open-guest-display', async (_event, displayId) => { const win = createGuestDisplay(displayId); if (win && !win.isDestroyed()) win.webContents.send('booth:guest-display-update', { mode: 'preview', caption: 'Welcome to BoothForge', total: 3, status: 'idle' }); return { success: true }; });
ipcMain.handle('booth:update-guest-display', async (_event, state) => { if (guestWindow && !guestWindow.isDestroyed()) guestWindow.webContents.send('booth:guest-display-update', state); return { open: Boolean(guestWindow && !guestWindow.isDestroyed()) }; });
ipcMain.handle('booth:open-layout-designer', async () => { createLayoutDesigner(); return { success: true }; });

ipcMain.handle('booth:get-network-info', async () => ({ phoneUrl: `https://${getLanAddress()}:${LAN_PORT}/phone`, ip: getLanAddress(), port: LAN_PORT }));
ipcMain.handle('booth:publish-photo', async (_event, { dataUrl, rawPhotos = [] }) => {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/png;base64,')) throw new Error('Invalid photo data.');
  const safeRawPhotos = Array.isArray(rawPhotos) ? rawPhotos.filter((photo) => typeof photo === 'string' && /^data:image\/png;base64,/.test(photo)).slice(0, 12) : [];
  const id = crypto.randomBytes(8).toString('hex');
  sharedPhotos.set(id, { framed: dataUrl, rawPhotos: safeRawPhotos });
  return { id, url: `https://${getLanAddress()}:${LAN_PORT}/guest/${id}` };
});
