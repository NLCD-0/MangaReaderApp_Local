/* ============================================
   LOCALDOCS READER — App Logic
   File System Access API + PDF.js + marked.js
   ============================================ */

// ---- CONSTANTS ----
// Special value for the AO3 image icon
const AO3_ICON = '__ao3__';
const AO3_ICON_SRC = '../ao3_icon.png';

// The 3 fixed icon choices
const ICON_OPTIONS = [
    { value: '📚', label: 'Books' },
    { value: AO3_ICON, label: 'AO3', img: AO3_ICON_SRC },
    { value: '📖', label: 'Book' },
];

// Returns an HTML string for rendering any icon value
function iconHtml(value, size = '1.6rem') {
    if (value === AO3_ICON) {
        return `<img src="${AO3_ICON_SRC}" alt="AO3" style="width:${size};height:${size};object-fit:contain;vertical-align:middle;border-radius:3px;">`;
    }
    return escHtml(value);
}

const STORAGE_KEY_FOLDERS  = 'localdocs_folders';
const STORAGE_KEY_PROGRESS = 'localdocs_progress';
const STORAGE_KEY_BOOKMARKS= 'localdocs_bookmarks';

// ---- STATE ----
const state = {
    // Configured folder entries { id, name, icon, handle }
    folders: [],
    // Current open folder handle (root of the current browse session)
    rootHandle: null,
    rootEntry: null, // folder entry object from state.folders
    // Navigation stack for the browser view: array of { handle, name } — breadcrumb path
    dirStack: [],
    // Current directory contents (files + subfolders)
    currentItems: [],
    // Reader
    currentFile: null,  // { name, handle, type }
    currentFilePath: null, // string key for progress/bookmarks
    renderGen: 0,
    currentPdfBlob: null,
    headerVisible: true,
    hideTimer: null,
    // navigationStack for back button: 'home' | 'browser'
    navStack: [],
};

// ---- CACHED DOM ----
const dom = {};
function cacheDom() {
    const ids = [
        'library-grid', 'home-empty', 'continue-reading', 'continue-reading-list',
        'view-home', 'view-browser', 'view-reader',
        'browser-title', 'browser-subtitle', 'breadcrumb', 'file-list',
        'reader-title', 'reader-progress', 'reader-header', 'reader-container',
        'chapter-nav', 'pdf-page-info',
        'btn-back-home', 'btn-back-browser',
        'btn-open-config', 'btn-close-config', 'config-modal',
        'config-folder-list', 'btn-pick-folder', 'btn-add-first',
        'btn-close-icon', 'icon-modal', 'icon-grid', 'icon-custom-input', 'btn-icon-confirm',
        'btn-bookmark', 'btn-browser-search', 'search-bar', 'search-input',
        'loading-overlay', 'loader-text', 'toast',
        'btn-clear-cache',
    ];
    ids.forEach(id => { dom[id] = document.getElementById(id); });
}

// ---- HELPERS ----
const escDiv = document.createElement('div');
function escHtml(s) { escDiv.textContent = s; return escDiv.innerHTML; }
function escAttr(s) { return s.replace(/"/g, '&quot;').replace(/'/g, '&#39;'); }

function formatSize(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / 1048576).toFixed(1) + ' MB';
}

function genId() { return Math.random().toString(36).slice(2); }

// ---- TOAST ----
let toastTimer = null;
function showToast(msg) {
    clearTimeout(toastTimer);
    dom.toast.textContent = msg;
    dom.toast.classList.add('visible');
    toastTimer = setTimeout(() => dom.toast.classList.remove('visible'), 2500);
}

// ---- LOADING ----
function showLoading(text) {
    dom['loader-text'].textContent = text || 'Loading…';
    dom['loading-overlay'].classList.add('active');
}
function hideLoading() { dom['loading-overlay'].classList.remove('active'); }

// ---- VIEW NAVIGATION ----
const allViews = [];
function initViews() {
    document.querySelectorAll('.view').forEach(v => allViews.push(v));
}
function showView(name) {
    allViews.forEach(v => v.classList.remove('active'));
    document.getElementById('view-' + name).classList.add('active');
    if (name !== 'reader') window.scrollTo(0, 0);
}

// ============================================
// FOLDER CONFIG — persistence
// ============================================
function loadFolderConfig() {
    try {
        const raw = localStorage.getItem(STORAGE_KEY_FOLDERS);
        if (!raw) return [];
        // Config entries: { id, name, icon } (handles are NOT serializable)
        return JSON.parse(raw);
    } catch { return []; }
}

function saveFolderConfig() {
    // Only save serializable parts (no FileSystemDirectoryHandle)
    const toSave = state.folders.map(({ id, name, icon }) => ({ id, name, icon }));
    try { localStorage.setItem(STORAGE_KEY_FOLDERS, JSON.stringify(toSave)); } catch {}
}

function initFolders() {
    const saved = loadFolderConfig();
    // Re-hydrate state — handles will be null until the user re-opens
    state.folders = saved.map(f => ({ ...f, handle: null }));
}

// ============================================
// PROGRESS & BOOKMARKS
// ============================================
let _progress = null;
function loadProgress() {
    if (_progress) return _progress;
    try { _progress = JSON.parse(localStorage.getItem(STORAGE_KEY_PROGRESS) || '{}'); }
    catch { _progress = {}; }
    return _progress;
}
function saveProgress(filePath) {
    const p = loadProgress();
    p[filePath] = Date.now();
    try { localStorage.setItem(STORAGE_KEY_PROGRESS, JSON.stringify(p)); } catch {}
}
function getRecentFiles() {
    const p = loadProgress();
    return Object.entries(p)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 10);
}

let _bookmarks = null;
function loadBookmarks() {
    if (_bookmarks) return _bookmarks;
    try { _bookmarks = JSON.parse(localStorage.getItem(STORAGE_KEY_BOOKMARKS) || '{}'); }
    catch { _bookmarks = {}; }
    return _bookmarks;
}
function saveBookmark(filePath, scrollY) {
    const bm = loadBookmarks();
    bm[filePath] = scrollY;
    _bookmarks = bm;
    try { localStorage.setItem(STORAGE_KEY_BOOKMARKS, JSON.stringify(bm)); } catch {}
}
function getBookmark(filePath) {
    const v = loadBookmarks()[filePath];
    return v !== undefined ? v : null;
}
function clearBookmark(filePath) {
    const bm = loadBookmarks();
    delete bm[filePath];
    _bookmarks = bm;
    try { localStorage.setItem(STORAGE_KEY_BOOKMARKS, JSON.stringify(bm)); } catch {}
}

// ============================================
// CLEAR ALL CACHE
// ============================================
let _clearPending = false;
let _clearPendingTimer = null;

async function clearAllCache() {
    const btn = dom['btn-clear-cache'];

    // Two-step confirm: first click arms it, second click fires
    if (!_clearPending) {
        _clearPending = true;
        btn.textContent = '⚠ Tap again to confirm';
        btn.style.background = 'linear-gradient(135deg, #a93226 0%, #c0392b 100%)';
        _clearPendingTimer = setTimeout(() => {
            _clearPending = false;
            btn.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4h6v2"/></svg> Clear all cached data`;
            btn.style.background = '';
        }, 3000);
        return;
    }

    // Confirmed — clear everything
    clearTimeout(_clearPendingTimer);
    _clearPending = false;

    // 1. Wipe localStorage progress & bookmarks
    try { localStorage.removeItem(STORAGE_KEY_PROGRESS); } catch {}
    try { localStorage.removeItem(STORAGE_KEY_BOOKMARKS); } catch {}

    // 2. Reset in-memory caches
    _progress  = {};
    _bookmarks = {};

    // 3. Purge all service worker caches
    if ('caches' in window) {
        try {
            const keys = await caches.keys();
            await Promise.all(keys.map(k => caches.delete(k)));
        } catch {}
    }

    // 4. Shake animation feedback
    btn.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4h6v2"/></svg> Clear all cached data`;
    btn.style.background = '';
    btn.classList.add('shaking');
    setTimeout(() => btn.classList.remove('shaking'), 400);

    // 5. Refresh home view (wipes Continue Reading)
    renderHome();

    showToast('🗑️ Cache cleared — all history & bookmarks removed');
}

// ============================================
// HOME VIEW
// ============================================
function renderHome() {
    const grid = dom['library-grid'];
    const emptyEl = dom['home-empty'];

    if (state.folders.length === 0) {
        grid.innerHTML = '';
        emptyEl.style.display = 'flex';
        dom['continue-reading'].style.display = 'none';
        return;
    }

    emptyEl.style.display = 'none';

    grid.innerHTML = state.folders.map(folder => `
        <div class="folder-card" data-id="${escAttr(folder.id)}">
            <div class="folder-icon">${iconHtml(folder.icon, '2.2rem')}</div>
            <div class="folder-info">
                <div class="folder-name">${escHtml(folder.name)}</div>
                <div class="folder-desc">${folder.handle ? 'Ready' : 'Click to open'}</div>
            </div>
            <div class="folder-arrow">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18l6-6-6-6"/></svg>
            </div>
        </div>
    `).join('');

    renderContinueReading();
}

function renderContinueReading() {
    const section = dom['continue-reading'];
    const list   = dom['continue-reading-list'];
    const recent  = getRecentFiles();

    if (recent.length === 0) { section.style.display = 'none'; return; }

    section.style.display = 'block';
    list.innerHTML = recent.map(([filePath, ts]) => {
        const parts = filePath.split('/');
        const fileName = parts.pop() || filePath;
        const folderName = parts[0] || '';
        const folderEntry = state.folders.find(f => f.name === folderName);
        const icn = folderEntry ? folderEntry.icon : '📄';
        const hasBm = getBookmark(filePath) !== null;
        return `<div class="cr-card" data-path="${escAttr(filePath)}">
            <div class="cr-icon">${iconHtml(icn, '1.2rem')}</div>
            <div class="cr-info">
                <div class="cr-folder">${escHtml(folderName || 'Unknown')}</div>
                <div class="cr-file">${escHtml(fileName)}</div>
            </div>
            ${hasBm ? '<span title="Bookmarked">🔖</span>' : ''}
            <button class="cr-remove" data-path="${escAttr(filePath)}" title="Remove">×</button>
        </div>`;
    }).join('');
}

// ============================================
// CONFIG MODAL — Folder management
// ============================================
let iconPickTarget = null; // { folderId } or 'new'
let iconPickResolve = null;

function openConfig() {
    renderConfigList();
    dom['config-modal'].classList.add('active');
}
function closeConfig() {
    dom['config-modal'].classList.remove('active');
}

function renderConfigList() {
    const list = dom['config-folder-list'];
    if (state.folders.length === 0) {
        list.innerHTML = '<p style="color:var(--text-dim);font-size:0.82rem;text-align:center;padding:12px 0">No folders added yet.</p>';
        return;
    }
    list.innerHTML = state.folders.map(f => `
        <div class="config-folder-row" data-id="${escAttr(f.id)}">
            <button class="cfg-icon-btn" data-id="${escAttr(f.id)}" title="Change icon">${iconHtml(f.icon, '1.4rem')}</button>
            <div class="cfg-info">
                <div class="cfg-name">${escHtml(f.name)}</div>
                <div class="cfg-path">${f.handle ? '✓ Handle available' : '⚠ Needs to be re-opened'}</div>
            </div>
            ${!f.handle ? `<button class="cfg-reopen-btn" data-reopen="${escAttr(f.id)}">Re-open</button>` : ''}
            <button class="cfg-delete-btn" data-delete="${escAttr(f.id)}" title="Remove folder">🗑</button>
        </div>
    `).join('');
}

// Pick a folder from disk
async function pickNewFolder() {
    let handle;
    try {
        handle = await window.showDirectoryPicker({ mode: 'read' });
    } catch (e) {
        // User cancelled
        return;
    }

    // Check if already added
    const existing = state.folders.find(f => f.name === handle.name);
    if (existing) {
        existing.handle = handle;
        saveFolderConfig();
        showToast('Folder already in library — handle refreshed');
        renderConfigList();
        renderHome();
        return;
    }

    // Pick icon first
    const icon = await promptIconPick();
    if (icon === null) return; // Cancelled

    const entry = { id: genId(), name: handle.name, icon, handle };
    state.folders.push(entry);
    saveFolderConfig();
    renderConfigList();
    renderHome();
    showToast(`✓ "${handle.name}" added to library`);
}

// Re-open a folder whose handle we lost
async function reopenFolder(folderId) {
    const entry = state.folders.find(f => f.id === folderId);
    if (!entry) return;
    let handle;
    try {
        handle = await window.showDirectoryPicker({ mode: 'read' });
    } catch { return; }
    if (handle.name !== entry.name) {
        showToast('Folder name mismatch — pick the correct folder');
        return;
    }
    entry.handle = handle;
    renderConfigList();
    renderHome();
    showToast('✓ Folder re-linked');
}

function deleteFolder(folderId) {
    state.folders = state.folders.filter(f => f.id !== folderId);
    saveFolderConfig();
    renderConfigList();
    renderHome();
    showToast('Folder removed from library');
}

// ============================================
// ICON PICKER
// ============================================
function buildIconGrid() {
    dom['icon-grid'].innerHTML = ICON_OPTIONS.map(opt => {
        const inner = opt.img
            ? `<img src="${opt.img}" alt="${escAttr(opt.label)}" style="width:2.2rem;height:2.2rem;object-fit:contain;border-radius:4px;">`
            : `<span style="font-size:2.2rem;line-height:1">${opt.value}</span>`;
        return `<div class="icon-option icon-option-big" data-emoji="${escAttr(opt.value)}" title="${escAttr(opt.label)}">${inner}<div class="icon-option-label">${escHtml(opt.label)}</div></div>`;
    }).join('');
}

let _selectedEmoji = null;

function promptIconPick() {
    return new Promise(resolve => {
        iconPickResolve = resolve;
        _selectedEmoji = null;
        dom['icon-custom-input'].value = '';
        dom['icon-grid'].querySelectorAll('.icon-option.selected').forEach(el => el.classList.remove('selected'));
        dom['icon-modal'].classList.add('active');
    });
}

function closeIconModal(result) {
    dom['icon-modal'].classList.remove('active');
    if (iconPickResolve) {
        iconPickResolve(result);
        iconPickResolve = null;
    }
}

// Change icon for existing folder
async function changeIconForFolder(folderId) {
    const entry = state.folders.find(f => f.id === folderId);
    if (!entry) return;
    const icon = await promptIconPick();
    if (icon === null) return;
    entry.icon = icon;
    saveFolderConfig();
    renderConfigList();
    renderHome();
    showToast('Icon updated');
}

// ============================================
// BROWSER VIEW — directory listing
// ============================================
async function openRootFolder(folderId) {
    const entry = state.folders.find(f => f.id === folderId);
    if (!entry) return;

    // Need a fresh handle if we don't have one
    if (!entry.handle) {
        showToast('Please re-open this folder first (use ⚙ settings)');
        return;
    }

    // Check / request permission
    const perm = await entry.handle.queryPermission({ mode: 'read' });
    if (perm !== 'granted') {
        const req = await entry.handle.requestPermission({ mode: 'read' });
        if (req !== 'granted') {
            showToast('Permission denied');
            return;
        }
    }

    state.rootHandle = entry.handle;
    state.rootEntry  = entry;
    state.dirStack   = [{ handle: entry.handle, name: entry.name }];
    state.navStack   = ['home'];
    await loadDirectory(entry.handle, entry.name);
}

async function loadDirectory(dirHandle, name) {
    showLoading('Reading folder…');
    try {
        const items = [];
        for await (const [entryName, handle] of dirHandle.entries()) {
            items.push({ name: entryName, handle, kind: handle.kind });
        }
        // Sort: dirs first, then files; natural sort within each group
        items.sort((a, b) => {
            if (a.kind !== b.kind) return a.kind === 'directory' ? -1 : 1;
            return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
        });
        state.currentItems = items;

        dom['browser-title'].textContent = name;
        dom['browser-subtitle'].textContent = countItemsSummary(items);
        renderBreadcrumb();
        renderFileList(items);
        hideLoading();
        showView('browser');
    } catch (err) {
        hideLoading();
        showToast('Error reading folder');
        console.error(err);
    }
}

function countItemsSummary(items) {
    const dirs  = items.filter(i => i.kind === 'directory').length;
    const files = items.filter(i => i.kind === 'file').length;
    const parts = [];
    if (dirs)  parts.push(dirs + (dirs === 1 ? ' folder' : ' folders'));
    if (files) parts.push(files + (files === 1 ? ' file' : ' files'));
    return parts.join(' · ') || 'Empty';
}

function renderBreadcrumb() {
    const bc = dom['breadcrumb'];
    bc.innerHTML = state.dirStack.map((seg, idx) => {
        const isLast = idx === state.dirStack.length - 1;
        const sep = idx > 0 ? '<span class="bc-sep">›</span>' : '';
        return `${sep}<span class="bc-item${isLast ? ' active' : ''}" data-depth="${idx}">${escHtml(seg.name)}</span>`;
    }).join('');
}

function fileType(name) {
    const ext = name.split('.').pop().toLowerCase();
    if (ext === 'pdf') return 'pdf';
    if (ext === 'md' || ext === 'markdown') return 'md';
    if (['txt','text','log','csv','json','yaml','yml','toml','ini','cfg','conf','xml','html','htm','js','ts','py','java','c','cpp','h','cs','rs','go','rb','php','sh','bat','ps1'].includes(ext)) return 'txt';
    return 'other';
}

function fileIcon(type) {
    return { dir: '📁', pdf: '📄', md: '📝', txt: '📃', other: '🗒️' }[type] || '🗒️';
}

function renderFileList(items, filter = '') {
    const list = dom['file-list'];
    const filtered = filter
        ? items.filter(i => i.name.toLowerCase().includes(filter.toLowerCase()))
        : items;

    if (filtered.length === 0) {
        list.innerHTML = `<div class="empty-state"><div class="empty-state-icon">📭</div><div class="empty-state-text">${filter ? 'No matches' : 'Empty folder'}</div></div>`;
        return;
    }

    // All items (dirs and files) use the root folder's icon
    const rootIcon = state.rootEntry?.icon || '📁';

    list.innerHTML = filtered.map(item => {
        const ftype = item.kind === 'directory' ? 'dir' : fileType(item.name);
        const metaText = item.kind === 'directory' ? 'Folder' : ftype.toUpperCase();

        return `<div class="file-item" data-name="${escAttr(item.name)}" data-kind="${item.kind}">
            <div class="file-type-icon ${ftype}">${iconHtml(rootIcon, '1.4rem')}</div>
            <div class="file-info">
                <div class="file-name">${escHtml(item.name)}</div>
                <div class="file-meta">${metaText}</div>
            </div>
            <div class="file-arrow">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18l6-6-6-6"/></svg>
            </div>
        </div>`;
    }).join('');
}

async function navigateInto(itemName) {
    const item = state.currentItems.find(i => i.name === itemName);
    if (!item) return;

    if (item.kind === 'directory') {
        state.dirStack.push({ handle: item.handle, name: item.name });
        await loadDirectory(item.handle, item.name);
    } else {
        // Open file in reader
        const ftype = fileType(item.name);
        if (ftype === 'other') {
            showToast('File type not supported for preview');
            return;
        }
        state.navStack.push('browser');
        await openFile(item.handle, item.name, ftype);
    }
}

async function breadcrumbNavigate(depth) {
    if (depth >= state.dirStack.length - 1) return; // already at this level
    const seg = state.dirStack[depth];
    state.dirStack = state.dirStack.slice(0, depth + 1);
    await loadDirectory(seg.handle, seg.name);
}

// ============================================
// READER
// ============================================

// -- PDF.js --
let pdfjsReady = false;
function initPdfJs() {
    if (pdfjsReady) return Promise.resolve();
    return new Promise(resolve => {
        const s = document.createElement('script');
        s.src = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
        s.onload = () => {
            pdfjsLib.GlobalWorkerOptions.workerSrc =
                'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
            pdfjsReady = true;
            resolve();
        };
        document.head.appendChild(s);
    });
}

// -- marked.js --
let markedReady = false;
function initMarked() {
    if (markedReady) return Promise.resolve();
    return new Promise(resolve => {
        const s = document.createElement('script');
        s.src = 'https://cdn.jsdelivr.net/npm/marked@12/marked.min.js';
        s.onload = () => { markedReady = true; resolve(); };
        document.head.appendChild(s);
    });
}

function buildFilePath(fileName) {
    // key = "RootFolderName/sub/…/filename"
    return state.dirStack.map(s => s.name).join('/') + '/' + fileName;
}

async function openFile(handle, name, ftype) {
    const filePath = buildFilePath(name);
    state.currentFile = { name, handle, ftype };
    state.currentFilePath = filePath;

    showLoading('Opening ' + name + '…');

    // AO3 folders: extract PDF text so Chrome Translate can work on it
    const isAo3Folder = state.rootEntry?.icon === AO3_ICON;

    try {
        if (ftype === 'pdf') {
            if (isAo3Folder) {
                await openPdfAsText(handle, name, filePath);
            } else {
                await openPdf(handle, name, filePath);
            }
        } else {
            await openText(handle, name, ftype, filePath);
        }
        saveProgress(filePath);
    } catch (err) {
        hideLoading();
        showToast('Error opening file');
        console.error(err);
    }
}

async function openPdf(handle, name, filePath) {
    await initPdfJs();
    const file = await handle.getFile();
    const buf  = await file.arrayBuffer();
    const gen  = ++state.renderGen;

    const pdfDoc = await pdfjsLib.getDocument({ data: buf }).promise;
    if (gen !== state.renderGen) return;

    const totalPages = pdfDoc.numPages;
    const container  = dom['reader-container'];
    container.innerHTML = '';
    container.className = 'reader-container';

    dom['reader-title'].textContent = name.replace(/\.pdf$/i, '');
    dom['reader-progress'].textContent = totalPages + ' pages';
    dom['pdf-page-info'].textContent   = '1 / ' + totalPages;
    dom['chapter-nav'].style.display   = 'block';
    dom['chapter-nav'].classList.remove('hidden');

    state.currentPdfBlob = file;
    updateBookmarkBtn();

    hideLoading();
    showView('reader');
    window.scrollTo(0, 0);
    state.headerVisible = true;
    dom['reader-header'].classList.remove('hidden');
    startHideTimer();

    const dpr = window.devicePixelRatio || 1;
    const cw  = Math.min(window.innerWidth, 860);
    const frag = document.createDocumentFragment();

    const renderPage = async (pageNum) => {
        if (gen !== state.renderGen) return;
        if (pageNum > totalPages) {
            container.appendChild(frag);
            // Restore bookmark
            const bm = getBookmark(filePath);
            if (bm !== null) setTimeout(() => {
                window.scrollTo({ top: bm, behavior: 'smooth' });
                showToast('📖 Restored bookmark');
            }, 150);
            return;
        }
        const page     = await pdfDoc.getPage(pageNum);
        if (gen !== state.renderGen) return;
        const unscaled = page.getViewport({ scale: 1 });
        const scale    = (cw * dpr) / unscaled.width;
        const vp       = page.getViewport({ scale });

        const canvas   = document.createElement('canvas');
        canvas.width   = vp.width;
        canvas.height  = vp.height;
        frag.appendChild(canvas);

        await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
        if (gen !== state.renderGen) return;

        dom['reader-progress'].textContent = `Rendering ${pageNum} / ${totalPages}`;
        if (pageNum % 5 === 0) container.appendChild(frag);
        renderPage(pageNum + 1);
    };
    renderPage(1);
}

// ---- PDF → Text extraction (AO3 mode — allows Chrome Translate) ----
async function openPdfAsText(handle, name, filePath) {
    await initPdfJs();
    const file = await handle.getFile();
    const buf  = await file.arrayBuffer();
    const gen  = ++state.renderGen;

    const pdfDoc = await pdfjsLib.getDocument({ data: buf }).promise;
    if (gen !== state.renderGen) return;

    const totalPages = pdfDoc.numPages;
    const pageTexts  = [];

    for (let p = 1; p <= totalPages; p++) {
        if (gen !== state.renderGen) return;
        dom['loader-text'].textContent = `Extracting text… ${p} / ${totalPages}`;
        const page    = await pdfDoc.getPage(p);
        const content = await page.getTextContent();

        let pageText = '';
        let lastY    = null;

        for (const item of content.items) {
            if (!item.str) continue;
            // New line when Y position shifts noticeably between items
            const y = item.transform ? item.transform[5] : null;
            if (lastY !== null && y !== null && Math.abs(y - lastY) > 2) {
                pageText += '\n';
            }
            pageText += item.str;
            if (item.hasEOL) pageText += '\n';
            lastY = y;
        }

        pageTexts.push(pageText.trim());
    }

    if (gen !== state.renderGen) return;

    const container = dom['reader-container'];
    container.innerHTML = '';
    container.className = 'reader-container doc-mode';
    dom['chapter-nav'].style.display = 'none';
    dom['reader-title'].textContent   = name.replace(/\.pdf$/i, '');
    dom['reader-progress'].textContent = `${totalPages} pages · Text`;

    const docDiv = document.createElement('div');
    docDiv.className = 'doc-container';

    // Render each page's text as paragraphs — real DOM text = Chrome Translate works
    for (const [i, pageText] of pageTexts.entries()) {
        // Split on blank lines to get paragraph breaks within the page
        const paras = pageText.split(/\n{2,}/);
        for (const raw of paras) {
            const trimmed = raw.replace(/\n/g, ' ').replace(/\s{2,}/g, ' ').trim();
            if (!trimmed) continue;
            const p = document.createElement('p');
            p.textContent = trimmed;
            docDiv.appendChild(p);
        }
        // Visual page separator (not a heading — keeps text selectable)
        if (i < pageTexts.length - 1) {
            const sep = document.createElement('hr');
            sep.title = `Page ${i + 2}`;
            docDiv.appendChild(sep);
        }
    }

    container.appendChild(docDiv);

    hideLoading();
    showView('reader');
    window.scrollTo(0, 0);
    state.headerVisible = true;
    dom['reader-header'].classList.remove('hidden');

    updateBookmarkBtn();

    const bm = getBookmark(filePath);
    if (bm !== null) setTimeout(() => {
        window.scrollTo({ top: bm, behavior: 'smooth' });
        showToast('📖 Restored bookmark');
    }, 200);
}

async function openText(handle, name, ftype, filePath) {
    const file = await handle.getFile();
    const text = await file.text();

    const container = dom['reader-container'];
    container.innerHTML = '';
    container.className = 'reader-container doc-mode';
    dom['chapter-nav'].style.display = 'none';
    dom['reader-title'].textContent    = name.replace(/\.(md|markdown|txt|text|log)$/i, '');

    const docDiv = document.createElement('div');
    docDiv.className = 'doc-container';

    if (ftype === 'md') {
        await initMarked();
        marked.setOptions({ breaks: true, gfm: true });
        docDiv.innerHTML = marked.parse(text);
        dom['reader-progress'].textContent = 'Markdown';
    } else {
        // plain text
        docDiv.classList.add('txt-mode');
        const pre = document.createElement('pre');
        pre.textContent = text;
        docDiv.appendChild(pre);
        dom['reader-progress'].textContent = 'Plain text · ' + formatSize(file.size);
    }

    container.appendChild(docDiv);

    hideLoading();
    showView('reader');
    window.scrollTo(0, 0);
    state.headerVisible = true;
    dom['reader-header'].classList.remove('hidden');
    dom['chapter-nav'].style.display = 'none';

    updateBookmarkBtn();

    // Restore bookmark
    const bm = getBookmark(filePath);
    if (bm !== null) setTimeout(() => {
        window.scrollTo({ top: bm, behavior: 'smooth' });
        showToast('📖 Restored bookmark');
    }, 200);
}

// ---- BOOKMARKS ----
function updateBookmarkBtn() {
    if (!state.currentFilePath) return;
    const marked = getBookmark(state.currentFilePath) !== null;
    dom['btn-bookmark'].classList.toggle('active', marked);
}

function toggleBookmark() {
    if (!state.currentFilePath) return;
    if (getBookmark(state.currentFilePath) !== null) {
        clearBookmark(state.currentFilePath);
        updateBookmarkBtn();
        showToast('Bookmark removed');
    } else {
        saveBookmark(state.currentFilePath, window.scrollY);
        updateBookmarkBtn();
        showToast('Bookmarked! 🔖');
    }
}

// ---- READER HEADER AUTO-HIDE ----
function startHideTimer() {
    clearTimeout(state.hideTimer);
    state.hideTimer = setTimeout(() => {
        state.headerVisible = false;
        dom['reader-header'].classList.add('hidden');
        if (dom['chapter-nav'].style.display !== 'none') {
            dom['chapter-nav'].classList.add('hidden');
        }
    }, 3000);
}

function toggleReaderUI() {
    state.headerVisible = !state.headerVisible;
    if (state.headerVisible) {
        dom['reader-header'].classList.remove('hidden');
        dom['chapter-nav'].classList.remove('hidden');
        startHideTimer();
    } else {
        dom['reader-header'].classList.add('hidden');
        dom['chapter-nav'].classList.add('hidden');
    }
}

// ---- CLEANUP ----
function cleanupReader() {
    ++state.renderGen;
    dom['reader-container'].innerHTML = '';
    dom['reader-container'].className = 'reader-container';
    state.currentPdfBlob = null;
    state.currentFile    = null;
    clearTimeout(state.hideTimer);
    dom['btn-bookmark'].classList.remove('active');
    dom['chapter-nav'].style.display = 'none';
}

// ============================================
// BACK NAVIGATION
// ============================================
async function goBack() {
    const prev = state.navStack.pop();
    if (prev === 'browser') {
        cleanupReader();
        renderFileList(state.currentItems);
        showView('browser');
    } else if (prev === 'home') {
        cleanupReader();
        renderHome();
        showView('home');
    } else {
        // From browser: go up a directory level
        if (state.dirStack.length > 1) {
            state.dirStack.pop();
            const top = state.dirStack[state.dirStack.length - 1];
            await loadDirectory(top.handle, top.name);
        } else {
            renderHome();
            showView('home');
        }
    }
}

// ============================================
// EVENT LISTENERS
// ============================================
document.addEventListener('DOMContentLoaded', () => {
    cacheDom();
    initViews();
    buildIconGrid();
    initFolders();
    renderHome();

    // ---- Home: folder card click ----
    dom['library-grid'].addEventListener('click', async e => {
        const card = e.target.closest('.folder-card');
        if (!card) return;
        const folderId = card.dataset.id;
        const entry = state.folders.find(f => f.id === folderId);
        if (!entry) return;

        if (!entry.handle) {
            // Need to pick the folder
            showToast('Pick the folder from your file system');
            try {
                const h = await window.showDirectoryPicker({ mode: 'read' });
                if (h.name !== entry.name) { showToast('Folder name mismatch'); return; }
                entry.handle = h;
            } catch { return; }
        }
        openRootFolder(folderId);
    });

    // ---- Continue reading ----
    dom['continue-reading-list'].addEventListener('click', async e => {
        const removeBtn = e.target.closest('.cr-remove');
        if (removeBtn) {
            e.stopPropagation();
            const filePath = removeBtn.dataset.path;
            const p = loadProgress();
            delete p[filePath];
            _progress = p;
            try { localStorage.setItem(STORAGE_KEY_PROGRESS, JSON.stringify(p)); } catch {}
            renderContinueReading();
            return;
        }
        const card = e.target.closest('.cr-card');
        if (!card) return;
        showToast('Open the folder from the library to continue reading');
    });

    // ---- Home empty: add first folder ----
    dom['btn-add-first'].addEventListener('click', () => openConfig());

    // ---- Back buttons ----
    dom['btn-back-home'].addEventListener('click', async () => {
        if (state.dirStack.length > 1) {
            state.dirStack.pop();
            const top = state.dirStack[state.dirStack.length - 1];
            await loadDirectory(top.handle, top.name);
        } else {
            state.dirStack = [];
            state.rootHandle = null;
            renderHome();
            showView('home');
        }
    });

    dom['btn-back-browser'].addEventListener('click', async () => {
        await goBack();
    });

    // ---- Breadcrumb clicks ----
    dom['breadcrumb'].addEventListener('click', async e => {
        const item = e.target.closest('.bc-item');
        if (!item || item.classList.contains('active')) return;
        const depth = parseInt(item.dataset.depth, 10);
        await breadcrumbNavigate(depth);
    });

    // ---- File list click ----
    dom['file-list'].addEventListener('click', async e => {
        const item = e.target.closest('.file-item');
        if (!item) return;
        await navigateInto(item.dataset.name);
    });

    // ---- Search button toggle ----
    dom['btn-browser-search'].addEventListener('click', () => {
        const bar = dom['search-bar'];
        const isHidden = bar.style.display === 'none';
        bar.style.display = isHidden ? 'block' : 'none';
        if (isHidden) { dom['search-input'].value = ''; dom['search-input'].focus(); }
        else { renderFileList(state.currentItems); }
    });

    dom['search-input'].addEventListener('input', e => {
        renderFileList(state.currentItems, e.target.value);
    });

    // ---- Reader: tap to toggle UI ----
    dom['reader-container'].addEventListener('click', () => toggleReaderUI());

    // ---- Bookmark ----
    dom['btn-bookmark'].addEventListener('click', e => { e.stopPropagation(); toggleBookmark(); });

    // ---- Config modal ----
    dom['btn-open-config'].addEventListener('click', openConfig);
    dom['btn-close-config'].addEventListener('click', closeConfig);
    dom['config-modal'].addEventListener('click', e => { if (e.target === dom['config-modal']) closeConfig(); });

    dom['btn-pick-folder'].addEventListener('click', pickNewFolder);

    // Config folder list events (delegation)
    dom['config-folder-list'].addEventListener('click', async e => {
        // Delete
        const delBtn = e.target.closest('[data-delete]');
        if (delBtn) { deleteFolder(delBtn.dataset.delete); return; }
        // Re-open
        const reopenBtn = e.target.closest('[data-reopen]');
        if (reopenBtn) { await reopenFolder(reopenBtn.dataset.reopen); return; }
        // Icon change
        const iconBtn = e.target.closest('.cfg-icon-btn');
        if (iconBtn) { await changeIconForFolder(iconBtn.dataset.id); return; }
    });

    // ---- Icon modal ----
    dom['btn-close-icon'].addEventListener('click', () => closeIconModal(null));
    dom['icon-modal'].addEventListener('click', e => { if (e.target === dom['icon-modal']) closeIconModal(null); });

    dom['icon-grid'].addEventListener('click', e => {
        const opt = e.target.closest('.icon-option');
        if (!opt) return;
        // Immediately confirm — Apply button is hidden, so close on click
        closeIconModal(opt.dataset.emoji);
    });

    dom['btn-icon-confirm'].addEventListener('click', () => {
        const custom = dom['icon-custom-input'].value.trim();
        const chosen = custom || _selectedEmoji;
        if (!chosen) { showToast('Pick an icon first'); return; }
        closeIconModal(chosen);
    });

    // ---- Clear cache ----
    dom['btn-clear-cache'].addEventListener('click', () => clearAllCache());

    // Also confirm with Enter on custom input
    dom['icon-custom-input'].addEventListener('keydown', e => {
        if (e.key === 'Enter') dom['btn-icon-confirm'].click();
    });

    // Browser back button
    window.addEventListener('popstate', () => goBack());

    // ---- CLEANUP ON CLOSE ----
    // Clear all persisted data when the app/tab is closed
    function cleanupOnClose() {
        // Synchronous — guaranteed to run during unload
        try { localStorage.removeItem(STORAGE_KEY_FOLDERS); } catch {}
        try { localStorage.removeItem(STORAGE_KEY_PROGRESS); } catch {}
        try { localStorage.removeItem(STORAGE_KEY_BOOKMARKS); } catch {}

        // Fire-and-forget async cache purge (best-effort)
        if ('caches' in window) {
            caches.keys().then(keys => Promise.all(keys.map(k => caches.delete(k)))).catch(() => {});
        }
        // Unregister service worker
        if ('serviceWorker' in navigator) {
            navigator.serviceWorker.getRegistrations().then(regs => {
                regs.forEach(r => r.unregister());
            }).catch(() => {});
        }
    }

    window.addEventListener('beforeunload', cleanupOnClose);
    window.addEventListener('pagehide', cleanupOnClose);

    // Service Worker
    if ('serviceWorker' in navigator &&
        (location.protocol === 'https:' || location.hostname === 'localhost')) {
        navigator.serviceWorker.register('sw.js').catch(() => {});
    }
});
