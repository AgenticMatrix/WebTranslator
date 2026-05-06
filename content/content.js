/**
 * DeepSeek 网页翻译 - Content Script
 * 提取页面文本 -> 合并成合理大小的批次 -> 并发翻译 -> 应用到页面
 */

let isTranslating = false;
let translationMode = false;
let originalTexts = new Map();
let translationBanner = null;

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
  document.getElementById('ds-banner-text').textContent = text;
  document.getElementById('ds-progress-bar').style.width = `${progress}%`;
}

function updateBannerProgress(completed, total) {
  const pct = total > 0 ? Math.round((completed / total) * 100) : 0;
  document.getElementById('ds-banner-text').textContent = `翻译中... ${completed}/${total}`;
  document.getElementById('ds-progress-bar').style.width = `${pct}%`;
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
        if (/^[\d\s\W]+$/.test(text)) return NodeFilter.FILTER_REJECT;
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

/**
 * 将逐段文本合并成批次，每个批次默认最多 mergeSize 段，
 * 但如果拼接后字符数超过 maxChars，则提前截断。
 * 这样既保证了翻译效率（少请求），又不会超出模型上下文。
 */
function mergeTexts(texts, mergeSize, maxChars) {
  if (!texts || texts.length === 0) return [];

  const batches = [];       // [{texts: string[], merged: string}]
  let currentBatch = [];
  let currentLen = 0;

  for (const t of texts) {
    if (!t) {
      currentBatch.push('');
      continue;
    }
    // 如果当前批次已达 mergeSize 段，或者加上这一段就超过 maxChars，新开一批
    if (currentBatch.length >= mergeSize ||
        (currentLen + t.length > maxChars && currentBatch.length > 0)) {
      batches.push({
        texts: currentBatch,
        merged: currentBatch.join('\n---\n')
      });
      currentBatch = [];
      currentLen = 0;
    }
    currentBatch.push(t);
    currentLen += t.length;
  }

  // 最后一批
  if (currentBatch.length > 0) {
    batches.push({
      texts: currentBatch,
      merged: currentBatch.join('\n---\n')
    });
  }

  return batches;
}

/**
 * 从翻译后的批次结果拆回文本数组
 */
function splitResults(batches, translations) {
  const result = [];
  const sep = '\n---\n';
  for (let i = 0; i < batches.length; i++) {
    const batch = batches[i];
    const translated = translations[i] || '';
    // 按分隔符拆分，返回的段数应等于 batch.texts.length
    const parts = translated.split(sep);
    // 如果切分段数不匹配，用原文兜底
    for (let j = 0; j < batch.texts.length; j++) {
      if (j < parts.length && parts[j].trim()) {
        result.push(parts[j]);
      } else {
        result.push(batch.texts[j]); // 原文兜底
      }
    }
  }
  return result;
}

// ======================== 翻译流程 ========================

async function translatePage(targetLang, sourceLang) {
  if (isTranslating) return;
  isTranslating = true;
  translationMode = true;

  showBanner('正在提取页面内容...');

  const textNodes = extractTextNodes();
  if (textNodes.length === 0) {
    hideBanner();
    isTranslating = false;
    return;
  }

  const texts = textNodes.map(node => node.textContent.trim()).filter(t => t.length > 0);
  if (texts.length === 0) {
    hideBanner();
    isTranslating = false;
    return;
  }

  // 保存原文
  textNodes.forEach((node, i) => {
    originalTexts.set(node, node.textContent);
  });

  // 读取配置
  const config = await getConfig();
  const concurrency = config.concurrency || 6;
  // 默认 100 段合并为一条，拼接后超过 10000 字符则提前截断
  const mergeSize = config.mergeSize ?? 100;
  const maxChars = config.maxMergeChars ?? 10000;

  // 合并文本
  const batches = mergeTexts(texts, mergeSize, maxChars);
  const batchCount = batches.length;
  const mergedTexts = batches.map(b => b.merged);

  showBanner(`正在翻译 ${texts.length} 段 → ${batchCount} 批(并发${concurrency})...`, 0);

  try {
    // 一次性发给 background 并发翻译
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

    // 拆回逐段结果
    const translated = splitResults(batches, translatedBatches);

    // 应用到页面 DOM
    let applyCount = 0;
    textNodes.forEach((node, i) => {
      if (translated[i] && node.parentElement) {
        node.textContent = translated[i];
        applyCount++;
      }
    });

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
  translationMode = false;
  showBanner('已恢复原文');
  setTimeout(hideBanner, 2000);
}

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

    case 'translateProgress':
      updateBannerProgress(request.completed, request.total);
      break;

    case 'isTranslating':
      sendResponse({ isTranslating });
      break;
  }
});
