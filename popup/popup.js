/**
 * DeepSeek 网页翻译 - Popup Script
 */

document.addEventListener('DOMContentLoaded', () => {
  initPopup();
});

async function initPopup() {
  // 优先绑定事件监听器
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
  
  // 获取当前标签页并检查翻译状态
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab) {
      try {
        const response = await chrome.tabs.sendMessage(tab.id, { action: 'isTranslating' });
        if (response && response.isTranslating) {
          updateStatus('翻译进行中...', true);
          const btn = document.getElementById('translateBtn');
          if (btn) btn.disabled = true;
        }
      } catch (e) {
        // content script 可能还没加载
      }
    }
  } catch (e) {
    // 忽略标签页查询错误
  }
}

function bindEventListeners() {
  // 设置按钮 -> 打开选项页面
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

  // 恢复原文按钮
  const restoreBtn = document.getElementById('restoreBtn');
  if (restoreBtn) {
    restoreBtn.addEventListener('click', handleRestore);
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
  const restoreBtn = document.getElementById('restoreBtn');
  
  // 检查 API Key
  const cfg = await getConfig();
  if (!cfg.apiKey) {
    updateStatus('❌ 请先在设置中配置 API Key', false);
    return;
  }
  
  if (translateBtn) translateBtn.disabled = true;
  if (restoreBtn) restoreBtn.disabled = true;
  updateStatus('⏳ 翻译中...', true);
  
  // 获取当前标签页
  let tab;
  try {
    [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  } catch (e) {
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
      updateStatus('✅ 翻译完成', false);
      if (restoreBtn) restoreBtn.disabled = false;
    } else {
      updateStatus('❌ 翻译失败', false);
      if (translateBtn) translateBtn.disabled = false;
    }
  } catch (err) {
    // 尝试重新注入 content script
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
            updateStatus('✅ 翻译完成', false);
            if (restoreBtn) restoreBtn.disabled = false;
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

async function handleRestore() {
  const translateBtn = document.getElementById('translateBtn');
  const restoreBtn = document.getElementById('restoreBtn');
  
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab) {
      updateStatus('❌ 无法获取当前标签页', false);
      return;
    }
    await chrome.tabs.sendMessage(tab.id, { action: 'restoreOriginal' });
    updateStatus('↩️ 已恢复原文', false);
    if (translateBtn) translateBtn.disabled = false;
    if (restoreBtn) restoreBtn.disabled = true;
  } catch (err) {
    updateStatus('❌ 恢复失败: ' + err.message, false);
  }
}

function handleSwapLang() {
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

function getConfig() {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ action: 'getConfig' }, (response) => {
      if (response && response.success) {
        resolve(response.data);
      } else {
        resolve({});
      }
    });
  });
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
