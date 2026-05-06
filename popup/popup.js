/**
 * DeepSeek 网页翻译 - Popup Script
 * 支持翻译缓存和原文/译文自由切换
 */

document.addEventListener('DOMContentLoaded', () => {
  initPopup();
});

async function initPopup() {
  bindEventListeners();

  // 加载配置
  const config = await getConfig();

  // 设置语言选择
  const sourceLangEl = document.getElementById('sourceLang');
  const targetLangEl = document.getElementById('targetLang');
  if (sourceLangEl) sourceLangEl.value = config.sourceLang || 'auto';
  if (targetLangEl) targetLangEl.value = config.targetLang || '中文';

  // 检查 API Key 状态
  updateApiStatus(config.apiKey);

  // 获取当前标签页，同步状态（缓存信息、是否显示译文）
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab) {
      await syncPopupState(tab);
    }
  } catch (e) {
    // 忽略
  }
}

/** 从 content script 获取当前状态，更新 UI */
async function syncPopupState(tab) {
  try {
    const response = await chrome.tabs.sendMessage(tab.id, { action: 'getState' });
    if (!response) return;

    const { isTranslating, showingTranslation, cachedCount } = response;
    const translateBtn = document.getElementById('translateBtn');
    const toggleRow = document.getElementById('toggleRow');
    const showTransBtn = document.getElementById('showTransBtn');
    const showOrigBtn = document.getElementById('showOrigBtn');

    if (isTranslating) {
      if (translateBtn) translateBtn.disabled = true;
      updateStatus('翻译进行中...', true);
      return;
    }

    // 有缓存 / 已显示译文 → 显示切换行
    if (cachedCount > 0 || showingTranslation) {
      if (toggleRow) toggleRow.style.display = 'flex';
      if (translateBtn) translateBtn.style.display = 'none';

      if (showingTranslation) {
        if (showTransBtn) showTransBtn.classList.add('active');
        if (showOrigBtn) showOrigBtn.classList.remove('active');
        updateStatus(`✅ 翻译已缓存 (${cachedCount} 段)`, false);
      } else {
        if (showTransBtn) showTransBtn.classList.remove('active');
        if (showOrigBtn) showOrigBtn.classList.add('active');
        updateStatus(`📄 显示原文 (缓存 ${cachedCount} 段)`, false);
      }
    } else {
      if (toggleRow) toggleRow.style.display = 'none';
      if (translateBtn) translateBtn.style.display = 'flex';
    }
  } catch (e) {
    // content script 可能还没加载
  }
}

function bindEventListeners() {
  // 设置按钮
  const settingsBtn = document.getElementById('settingsBtn');
  if (settingsBtn) {
    settingsBtn.addEventListener('click', () => {
      chrome.runtime.openOptionsPage();
    });
  }

  // 翻译按钮
  const translateBtn = document.getElementById('translateBtn');
  if (translateBtn) {
    translateBtn.addEventListener('click', handleTranslate);
  }

  // 显示译文按钮
  const showTransBtn = document.getElementById('showTransBtn');
  if (showTransBtn) {
    showTransBtn.addEventListener('click', handleShowTranslation);
  }

  // 显示原文按钮
  const showOrigBtn = document.getElementById('showOrigBtn');
  if (showOrigBtn) {
    showOrigBtn.addEventListener('click', handleShowOriginal);
  }

  // 交换语言
  const swapBtn = document.getElementById('swapLang');
  if (swapBtn) {
    swapBtn.addEventListener('click', handleSwapLang);
  }

  // 保存语言偏好
  const sourceLangEl = document.getElementById('sourceLang');
  const targetLangEl = document.getElementById('targetLang');
  if (sourceLangEl) {
    sourceLangEl.addEventListener('change', () => {
      chrome.storage.sync.set({ sourceLang: sourceLangEl.value });
    });
  }
  if (targetLangEl) {
    targetLangEl.addEventListener('change', () => {
      chrome.storage.sync.set({ targetLang: targetLangEl.value });
    });
  }
}

async function handleTranslate() {
  const targetLang = document.getElementById('targetLang').value;
  const sourceLang = document.getElementById('sourceLang').value;
  const translateBtn = document.getElementById('translateBtn');

  // 检查 API Key
  const cfg = await getConfig();
  if (!cfg.apiKey) {
    updateStatus('❌ 请先在设置中配置 API Key', false);
    return;
  }

  if (translateBtn) translateBtn.disabled = true;
  updateStatus('⏳ 翻译中...', true);

  const tab = await getActiveTab();
  if (!tab) {
    updateStatus('❌ 无法获取当前标签页', false);
    if (translateBtn) translateBtn.disabled = false;
    return;
  }

  try {
    const response = await chrome.tabs.sendMessage(tab.id, {
      action: 'translatePage',
      targetLang,
      sourceLang
    });

    if (response && response.success) {
      updateStatus('✅ 翻译完成，已缓存', false);
      // 延迟一下等 content script 完成 DOM 更新，然后同步状态
      setTimeout(() => syncPopupState(tab), 100);
    } else {
      updateStatus('❌ 翻译失败', false);
      if (translateBtn) translateBtn.disabled = false;
    }
  } catch (err) {
    // 尝试注入 content script
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ['content/content.js']
      });
      await chrome.scripting.insertCSS({
        target: { tabId: tab.id },
        files: ['content/content.css']
      });

      setTimeout(async () => {
        try {
          const response = await chrome.tabs.sendMessage(tab.id, {
            action: 'translatePage',
            targetLang,
            sourceLang
          });
          if (response && response.success) {
            updateStatus('✅ 翻译完成，已缓存', false);
            setTimeout(() => syncPopupState(tab), 100);
          } else {
            updateStatus('❌ 翻译失败', false);
            if (translateBtn) translateBtn.disabled = false;
          }
        } catch (e3) {
          updateStatus('❌ 翻译失败: ' + e3.message, false);
          if (translateBtn) translateBtn.disabled = false;
        }
      }, 500);
    } catch (e2) {
      updateStatus('❌ 无法访问页面: ' + err.message, false);
      if (translateBtn) translateBtn.disabled = false;
    }
  }
}

async function handleShowTranslation() {
  const tab = await getActiveTab();
  if (!tab) return;

  try {
    // 带上语言参数，确保缓存 key 和翻译时一致
    await chrome.tabs.sendMessage(tab.id, {
      action: 'showTranslation',
      targetLang: document.getElementById('targetLang').value,
      sourceLang: document.getElementById('sourceLang').value
    });
    updateStatus('🌐 已切换为译文', false);
    setTimeout(() => syncPopupState(tab), 100);
  } catch (err) {
    updateStatus('❌ 切换失败: ' + err.message, false);
  }
}

async function handleShowOriginal() {
  const tab = await getActiveTab();
  if (!tab) return;

  try {
    await chrome.tabs.sendMessage(tab.id, { action: 'restoreOriginal' });
    updateStatus('📄 显示原文', false);
    setTimeout(() => syncPopupState(tab), 100);
  } catch (err) {
    updateStatus('❌ 切换失败: ' + err.message, false);
  }
}

async function handleSwapLang() {
  const source = document.getElementById('sourceLang');
  const target = document.getElementById('targetLang');
  if (!source || !target) return;

  const tmp = source.value;
  source.value = target.value;
  target.value = tmp;

  chrome.storage.sync.set({
    sourceLang: source.value,
    targetLang: target.value
  });
}

// ======================== 工具函数 ========================

function getConfig() {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ action: 'getConfig' }, (response) => {
      resolve(response?.success ? response.data : {});
    });
  });
}

async function getActiveTab() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return tab;
  } catch (e) {
    return null;
  }
}

function updateStatus(text, showProgress) {
  const statusText = document.getElementById('statusText');
  const progressContainer = document.getElementById('progressContainer');
  if (statusText) statusText.textContent = text;
  if (progressContainer) progressContainer.style.display = showProgress ? 'block' : 'none';
}

function updateApiStatus(apiKey) {
  const dot = document.getElementById('apiDot');
  const text = document.getElementById('apiStatusText');
  if (!dot || !text) return;

  if (apiKey && apiKey.length > 0) {
    dot.className = 'api-dot connected';
    const masked = apiKey.substring(0, 8) + '...' + apiKey.substring(apiKey.length - 4);
    text.textContent = `API Key: ${masked}`;
  } else {
    dot.className = 'api-dot disconnected';
    text.textContent = '未配置 API Key ⚠️';
  }
}
