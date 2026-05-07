/**
 * DeepSeek 网页翻译 - Content Script
 * 提取页面文本 -> 合并成批次 -> 并发翻译 -> 缓存 -> 应用到页面
 */

let isTranslating = false;
let showingTranslation = false;
let originalTexts = new Map();       // node -> 原文
let translationCache = null;         // { identifiers: [...], translations: [...] } 内存缓存
let translationBanner = null;
let pageKey = '';                    // 当前页面的缓存 key

// 当前页面的缓存 key（URL + 语言组合）
function getPageKey(targetLang, sourceLang) {
  return `trans:${location.origin}${location.pathname}:${targetLang}:${sourceLang}`;
}

// ======================== Banner UI ========================

function createBanner() {
  if (translationBanner) return;
  translationBanner = document.createElement('div');
  translationBanner.id = 'deepseek-translator-banner';
  translationBanner.innerHTML = `
    <div class="ds-banner-content">
      <span class="ds-banner-icon">🌐</span>
      <span class="ds-banner-text" id="ds-banner-text">准备翻译...</span>
      <div class="ds-banner-progress" id="ds-banner-progress">
        <div class="ds-progress-bar" id="ds-progress-bar"></div>
      </div>
      <button class="ds-banner-close" id="ds-banner-close">✕</button>
    </div>
  `;
  document.body.appendChild(translationBanner);
  document.getElementById('ds-banner-close').addEventListener('click', hideBanner);
}

function showBanner(text, progress = 0) {
  createBanner();
  translationBanner.classList.add('visible');
  const el = document.getElementById('ds-banner-text');
  if (el) el.textContent = text;
  const bar = document.getElementById('ds-progress-bar');
  if (bar) bar.style.width = `${progress}%`;
}

function updateBannerProgress(completed, total) {
  const pct = total > 0 ? Math.round((completed / total) * 100) : 0;
  const el = document.getElementById('ds-banner-text');
  if (el) el.textContent = `翻译中... ${completed}/${total}`;
  const bar = document.getElementById('ds-progress-bar');
  if (bar) bar.style.width = `${pct}%`;
}

function hideBanner() {
  if (translationBanner) {
    translationBanner.classList.remove('visible');
  }
}

// ======================== 文本提取 ========================

function extractTextNodes() {
  const walker = document.createTreeWalker(
    document.body,
    NodeFilter.SHOW_TEXT,
    {
      acceptNode(node) {
        const parent = node.parentElement;
        if (!parent) return NodeFilter.FILTER_REJECT;
        const tag = parent.tagName;
        if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' ||
            tag === 'TEXTAREA' || tag === 'INPUT' || tag === 'SELECT' || tag === 'OPTION' ||
            tag === 'CODE' || tag === 'PRE') {
          return NodeFilter.FILTER_REJECT;
        }
        if (parent.closest('#deepseek-translator-banner')) {
          return NodeFilter.FILTER_REJECT;
        }
        const style = window.getComputedStyle(parent);
        if (style.display === 'none' || style.visibility === 'hidden') {
          return NodeFilter.FILTER_REJECT;
        }
        const text = node.textContent.trim();
        if (text.length < 2) return NodeFilter.FILTER_REJECT;
        // 检查文本是否包含任何实际内容（字母、数字、中文、日文、韩文等）
        // 不要用 \W，因为它会匹配中文日文等非拉丁字符
        // 如果文本只包含空白、标点、符号，则跳过
        if (/^[\s\d\p{P}\p{S}]+$/u.test(text)) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      }
    }
  );

  const nodes = [];
  while (walker.nextNode()) {
    nodes.push(walker.currentNode);
  }
  return nodes;
}

// ======================== 文本合并 ========================

function mergeTexts(texts, mergeSize, maxChars) {
  if (!texts || texts.length === 0) return [];

  const batches = [];
  let currentBatch = [];
  let currentLen = 0;

  for (const t of texts) {
    if (!t) {
      currentBatch.push('');
      continue;
    }
    if (currentBatch.length >= mergeSize ||
        (currentLen + t.length > maxChars && currentBatch.length > 0)) {
      batches.push({
        texts: currentBatch,
        merged: currentBatch.map((t, i) => `[SEGMENT_START ${i}]\n${t}\n[SEGMENT_END ${i}]`).join('\n')
      });
      currentBatch = [];
      currentLen = 0;
    }
    currentBatch.push(t);
    currentLen += t.length;
  }

  if (currentBatch.length > 0) {
    batches.push({
      texts: currentBatch,
      merged: currentBatch.map((t, i) => `[SEGMENT_START ${i}]\n${t}\n[SEGMENT_END ${i}]`).join('\n')
    });
  }

  return batches;
}

function splitResults(batches, translations) {
  const result = [];
  // 用正则提取每个 [SEGMENT_START n] ... [SEGMENT_END n] 块的内容
  const pattern = /\[SEGMENT_START (\d+)\]\n([\s\S]*?)\n\[SEGMENT_END \1\]/g;

  for (let i = 0; i < batches.length; i++) {
    const batch = batches[i];
    const translated = translations[i] || '';

    // 按序号提取
    const segments = new Map();
    let match;
    while ((match = pattern.exec(translated)) !== null) {
      const idx = parseInt(match[1]);
      const content = match[2].trim();
      segments.set(idx, content);
    }

    for (let j = 0; j < batch.texts.length; j++) {
      if (segments.has(j) && segments.get(j).length > 0) {
        result.push(segments.get(j));
      } else {
        result.push(batch.texts[j]);
      }
    }
  }
  return result;
}

// ======================== 节点标识（用于缓存匹配）==================

function buildNodeIdentifiers(nodes) {
  return nodes.map(node => {
    const parent = node.parentElement;
    if (!parent) return '';
    const xpath = getXPath(parent);
    const siblings = Array.from(parent.childNodes).filter(n => n.nodeType === Node.TEXT_NODE);
    const idx = siblings.indexOf(node);
    return `${xpath}:text:${idx}`;
  });
}

function getXPath(el) {
  if (!el || el === document.body) return '/html/body';
  let path = '';
  let current = el;
  while (current && current !== document.body) {
    let idx = 1;
    let sibling = current.previousElementSibling;
    while (sibling) {
      if (sibling.tagName === current.tagName) idx++;
      sibling = sibling.previousElementSibling;
    }
    const tag = current.tagName.toLowerCase();
    path = `/${tag}[${idx}]` + path;
    current = current.parentElement;
  }
  return '/html/body' + path;
}

// ======================== 缓存系统 ========================

/** 保存翻译结果——同时写入内存缓存和 session storage */
async function saveToCache(pKey, textNodes, translations, targetLang, sourceLang) {
  const identifiers = buildNodeIdentifiers(textNodes);
  
  // 写入内存缓存（优先使用，零延迟）
  translationCache = { identifiers, translations };
  pageKey = pKey;

  // 异步写入 session storage（用于刷新恢复）
  try {
    const chunkSize = 200;
    const chunks = [];
    for (let i = 0; i < identifiers.length; i += chunkSize) {
      chunks.push({
        identifiers: identifiers.slice(i, i + chunkSize),
        translations: translations.slice(i, i + chunkSize)
      });
    }

    const meta = {
      total: identifiers.length,
      chunkCount: chunks.length,
      targetLang,
      sourceLang,
      timestamp: Date.now(),
      url: location.href
    };
    await chrome.storage.session.set({ [`${pKey}_meta`]: meta });

    for (let c = 0; c < chunks.length; c++) {
      await chrome.storage.session.set({ [`${pKey}_chunk_${c}`]: chunks[c] });
    }
  } catch (e) {
    console.warn('storage 缓存写入失败:', e.message);
  }
}

/** 从内存缓存读取翻译（匹配当前 DOM 节点） */
function getTranslationFromMemory(textNodes) {
  if (!translationCache) return null;
  const { identifiers: cachedIds, translations } = translationCache;
  if (!cachedIds || !translations) return null;

  const currentIds = buildNodeIdentifiers(textNodes);
  const map = new Map();
  for (let i = 0; i < cachedIds.length; i++) {
    map.set(cachedIds[i], translations[i]);
  }
  const matched = currentIds.map(id => map.get(id) || null);
  return matched;
}

/** 从 session storage 读取缓存（页面刷新后使用） */
async function loadFromStorage(pKey, textNodes) {
  try {
    const metaResult = await chrome.storage.session.get(`${pKey}_meta`);
    const meta = metaResult[`${pKey}_meta`];
    if (!meta) return null;

    const total = meta.total;
    const chunkCount = meta.chunkCount;

    const chunkKeys = [];
    for (let c = 0; c < chunkCount; c++) {
      chunkKeys.push(`${pKey}_chunk_${c}`);
    }
    const chunkResults = await chrome.storage.session.get(chunkKeys);

    const identifiers = [];
    const translations = [];
    for (let c = 0; c < chunkCount; c++) {
      const chunk = chunkResults[`${pKey}_chunk_${c}`];
      if (!chunk) return null;
      identifiers.push(...chunk.identifiers);
      translations.push(...chunk.translations);
    }

    if (identifiers.length !== total || translations.length !== total) return null;

    // 写入内存缓存，下次直接走内存
    translationCache = { identifiers, translations };

    const currentIds = buildNodeIdentifiers(textNodes);
    const map = new Map();
    for (let i = 0; i < identifiers.length; i++) {
      map.set(identifiers[i], translations[i]);
    }
    return currentIds.map(id => map.get(id) || null);
  } catch (e) {
    return null;
  }
}

async function clearPageCache(pKey) {
  try {
    const metaResult = await chrome.storage.session.get(`${pKey}_meta`);
    const meta = metaResult[`${pKey}_meta`];
    const keysToRemove = [`${pKey}_meta`];
    if (meta && meta.chunkCount) {
      for (let c = 0; c < meta.chunkCount; c++) {
        keysToRemove.push(`${pKey}_chunk_${c}`);
      }
    }
    await chrome.storage.session.remove(keysToRemove);
  } catch (e) {}
  translationCache = null;
}

// ======================== 翻译流程 ========================

/** 从缓存恢复译文——优先内存，其次 storage */
async function applyCachedTranslation(pKey, targetLang, sourceLang) {
  const textNodes = extractTextNodes();
  if (textNodes.length === 0) return false;

  // 1. 先查内存缓存
  let cached = getTranslationFromMemory(textNodes);

  // 2. 内存没有，查 storage
  if (!cached || !cached.every(t => t !== null)) {
    cached = await loadFromStorage(pKey, textNodes);
  }

  if (!cached || !cached.every(t => t !== null)) return false;

  // 保存原文（如果还没保存）
  if (originalTexts.size === 0) {
    textNodes.forEach(node => {
      originalTexts.set(node, node.textContent);
    });
  }

  let applyCount = 0;
  textNodes.forEach((node, i) => {
    if (cached[i] && node.parentElement) {
      node.textContent = cached[i];
      applyCount++;
    }
  });

  showingTranslation = true;
  showBanner(`🌐 已切换为译文 (${applyCount} 段)`);
  setTimeout(hideBanner, 2000);
  return true;
}

async function translatePage(targetLang, sourceLang) {
  if (isTranslating) return;
  isTranslating = true;

  showBanner('正在提取页面内容...');

  const textNodes = extractTextNodes();
  if (textNodes.length === 0) {
    hideBanner();
    isTranslating = false;
    return;
  }

  const texts = textNodes.map(node => node.textContent.trim());
  if (texts.length === 0) {
    hideBanner();
    isTranslating = false;
    return;
  }

  // 保存原文（保持与 textNodes 一一对应）
  originalTexts.clear();
  textNodes.forEach((node, i) => {
    originalTexts.set(node, texts[i]);
  });

  const config = await getConfig();
  const concurrency = config.concurrency || 6;
  const mergeSize = config.mergeSize ?? 100;
  const maxChars = config.maxMergeChars ?? 10000;
  const pKey = getPageKey(targetLang, sourceLang);

  // 检查缓存（优先内存，其次 storage）
  let cached = getTranslationFromMemory(textNodes);
  if (!cached || !cached.every(t => t !== null)) {
    cached = await loadFromStorage(pKey, textNodes);
  }

  if (cached && cached.every(t => t !== null)) {
    let applyCount = 0;
    textNodes.forEach((node, i) => {
      if (cached[i] !== null && cached[i] !== undefined && node.parentElement) {
        node.textContent = cached[i];
        applyCount++;
      }
    });
    showingTranslation = true;
    isTranslating = false;
    showBanner(`✅ 从缓存恢复: ${applyCount}/${texts.length} 段`);
    setTimeout(hideBanner, 2500);
    return true;
  }

  // 无缓存，开始翻译
  // 只翻译有实际内容的文本（空文本直接保留）
  const nonEmptyIndices = texts.map((t, i) => t.length > 0 ? i : -1).filter(i => i >= 0);
  const nonEmptyTexts = nonEmptyIndices.map(i => texts[i]);

  const batches = mergeTexts(nonEmptyTexts, mergeSize, maxChars);
  const batchCount = batches.length;
  const mergedTexts = batches.map(b => b.merged);

  showBanner(`正在翻译 ${nonEmptyTexts.length} 段 → ${batchCount} 批(并发${concurrency}) [${sourceLang}→${targetLang}]`, 0);

  try {
    const translatedBatches = await new Promise((resolve) => {
      chrome.runtime.sendMessage({
        action: 'translateAll',
        texts: mergedTexts,
        targetLang,
        sourceLang,
        concurrency
      }, (response) => {
        if (response && response.success) {
          resolve(response.data);
        } else {
          resolve(mergedTexts);
        }
      });
    });

    const translatedNonEmpty = splitResults(batches, translatedBatches);

    // 把翻译结果映射回完整数组（空文本位置保留原文）
    const translated = new Array(texts.length);
    for (let i = 0; i < texts.length; i++) {
      if (texts[i].length === 0) {
        translated[i] = ''; // 空文本保持空
      }
    }
    for (let k = 0; k < nonEmptyIndices.length; k++) {
      translated[nonEmptyIndices[k]] = translatedNonEmpty[k] || texts[nonEmptyIndices[k]];
    }

    // 写入缓存（内存 + storage）——用完整的 textNodes 数组
    saveToCache(pKey, textNodes, translated, targetLang, sourceLang);

    // 应用到页面 DOM
    let applyCount = 0;
    textNodes.forEach((node, i) => {
      if (translated[i] !== null && translated[i] !== undefined && node.parentElement) {
        node.textContent = translated[i];
        applyCount++;
      }
    });

    showingTranslation = true;
    showBanner(`✅ 翻译完成: ${applyCount}/${texts.length} 段 (${batchCount} 批)`);
    setTimeout(() => {
      if (isTranslating) {
        hideBanner();
        isTranslating = false;
      }
    }, 3000);

    return true;
  } catch (err) {
    console.error('翻译失败:', err);
    showBanner(`❌ 翻译失败: ${err.message}`);
    setTimeout(hideBanner, 5000);
    isTranslating = false;
    return false;
  }
}

function restoreOriginal() {
  for (const [node, text] of originalTexts.entries()) {
    if (node.parentElement) {
      node.textContent = text;
    }
  }
  showingTranslation = false;
  showBanner('已恢复原文');
  setTimeout(hideBanner, 2000);
}

// ======================== 页面初始化 / 缓存恢复 ========================

async function autoRestoreFromCache() {
  const textNodes = extractTextNodes();
  if (textNodes.length === 0) return false;

  const config = await getConfig();
  if (!config.apiKey) return false;

  const targetLang = config.targetLang || '中文';
  const sourceLang = config.sourceLang || 'auto';
  const pKey = getPageKey(targetLang, sourceLang);
  pageKey = pKey;

  // 先看看内存缓存（页面加载时通常没有，但以防万一）
  let cached = getTranslationFromMemory(textNodes);
  if (!cached || !cached.every(t => t !== null)) {
    cached = await loadFromStorage(pKey, textNodes);
  }

  if (!cached || !cached.every(t => t !== null)) return false;

  // 保存原文
  originalTexts.clear();
  textNodes.forEach(node => {
    originalTexts.set(node, node.textContent);
  });

  let applyCount = 0;
  textNodes.forEach((node, i) => {
    if (cached[i] && node.parentElement) {
      node.textContent = cached[i];
      applyCount++;
    }
  });

  showingTranslation = true;
  console.log(`DeepSeek Translator: 从缓存恢复 ${applyCount}/${textNodes.length} 段`);
  return true;
}

// 页面加载时自动恢复
(async () => {
  await autoRestoreFromCache();
})();

// ======================== 工具函数 ========================

function getConfig() {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ action: 'getConfig' }, (response) => {
      resolve(response?.success ? response.data : {});
    });
  });
}

// ======================== 消息监听 ========================

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  switch (request.action) {
    case 'translatePage':
      translatePage(request.targetLang, request.sourceLang)
        .then(r => sendResponse({ success: r }));
      return true;

    case 'restoreOriginal':
      restoreOriginal();
      isTranslating = false;
      sendResponse({ success: true });
      break;

    case 'showTranslation':
      (async () => {
        const targetLang = request.targetLang || (await getConfig()).targetLang || '中文';
        const sourceLang = request.sourceLang || (await getConfig()).sourceLang || 'auto';
        const pKey = getPageKey(targetLang, sourceLang);
        pageKey = pKey;
        const ok = await applyCachedTranslation(pKey, targetLang, sourceLang);
        if (!ok) {
          // 缓存没命中（理论上不应该，因为翻译时已经缓存了），走翻译
          const result = await translatePage(targetLang, sourceLang);
          sendResponse({ success: result });
        } else {
          sendResponse({ success: true });
        }
      })();
      return true;

    case 'translateProgress':
      updateBannerProgress(request.completed, request.total);
      break;

    case 'getState':
      sendResponse({
        isTranslating,
        showingTranslation,
        cachedCount: originalTexts.size
      });
      break;

    case 'isTranslating':
      sendResponse({ isTranslating });
      break;
  }
});
