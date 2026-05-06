/**
 * DeepSeek 网页翻译 - Content Script
 * 提取页面文本 -> 一次性发送所有文本到 background -> 并发翻译 -> 应用到页面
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
        // 跳过纯符号/数字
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

  showBanner(`正在翻译 (共 ${texts.length} 段)...`, 0);

  // 重要：先获取 concurrency 配置
  const config = await getConfig();
  const concurrency = config.concurrency || 6;

  try {
    // 一次性发给 background，background 内部并发翻译
    const translated = await new Promise((resolve) => {
      chrome.runtime.sendMessage({
        action: 'translateAll',
        texts,
        targetLang,
        sourceLang,
        concurrency
      }, (response) => {
        if (response && response.success) {
          resolve(response.data);
        } else {
          resolve(texts); // 整个失败，返回原文
        }
      });
    });

    // 应用到页面 DOM
    let applyCount = 0;
    textNodes.forEach((node, i) => {
      if (translated[i] && node.parentElement) {
        node.textContent = translated[i];
        applyCount++;
      }
    });

    showBanner(`✅ 翻译完成: ${applyCount}/${texts.length} 段`);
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
