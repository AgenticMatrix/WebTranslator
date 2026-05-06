/**
 * DeepSeek 网页翻译 - Options Script
 * 设置页面的交互逻辑
 */

document.addEventListener('DOMContentLoaded', async () => {
  // 加载配置
  const config = await chrome.storage.sync.get([
    'apiKey', 'apiUrl', 'model', 'targetLang', 'concurrency',
    'mergeSize', 'maxMergeChars', 'maxTextLength'
  ]);
  
  document.getElementById('apiKey').value = config.apiKey || '';
  document.getElementById('apiUrl').value = config.apiUrl || 'https://api.deepseek.com/v1/chat/completions';
  document.getElementById('model').value = config.model || 'deepseek-chat';
  document.getElementById('targetLang').value = config.targetLang || '中文';
  document.getElementById('concurrency').value = config.concurrency ?? 6;
  document.getElementById('mergeSize').value = config.mergeSize ?? 100;
  document.getElementById('maxMergeChars').value = config.maxMergeChars ?? 10000;
  document.getElementById('maxTextLength').value = config.maxTextLength || 2000;
  
  // 切换 API Key 可见性
  document.getElementById('toggleApiKey').addEventListener('click', () => {
    const input = document.getElementById('apiKey');
    input.type = input.type === 'password' ? 'text' : 'password';
  });
  
  // 保存设置
  document.getElementById('saveBtn').addEventListener('click', saveSettings);
  
  // 恢复默认
  document.getElementById('resetBtn').addEventListener('click', async () => {
    await chrome.storage.sync.set({
      apiKey: '',
      apiUrl: 'https://api.deepseek.com/v1/chat/completions',
      model: 'deepseek-chat',
      targetLang: '中文',
      concurrency: 6,
      mergeSize: 100,
      maxMergeChars: 10000,
      maxTextLength: 2000
    });
    
    document.getElementById('apiKey').value = '';
    document.getElementById('apiUrl').value = 'https://api.deepseek.com/v1/chat/completions';
    document.getElementById('model').value = 'deepseek-chat';
    document.getElementById('targetLang').value = '中文';
    document.getElementById('concurrency').value = 6;
    document.getElementById('mergeSize').value = 100;
    document.getElementById('maxMergeChars').value = 10000;
    document.getElementById('maxTextLength').value = 2000;
    
    showSaveStatus('已恢复默认设置', 'success');
  });
  
  // 测试 API 连接
  document.getElementById('testBtn').addEventListener('click', testConnection);
});

async function saveSettings() {
  const apiKey = document.getElementById('apiKey').value.trim();
  const apiUrl = document.getElementById('apiUrl').value.trim();
  const model = document.getElementById('model').value;
  const targetLang = document.getElementById('targetLang').value;
  const concurrency = parseInt(document.getElementById('concurrency').value) || 6;
  const mergeSize = parseInt(document.getElementById('mergeSize').value) || 100;
  const maxMergeChars = parseInt(document.getElementById('maxMergeChars').value) || 10000;
  const maxTextLength = parseInt(document.getElementById('maxTextLength').value) || 2000;
  
  if (!apiKey) {
    showSaveStatus('⚠️ 请输入 API Key', 'error');
    return;
  }
  
  if (!apiKey.startsWith('sk-')) {
    showSaveStatus('⚠️ API Key 格式不正确，应以 sk- 开头', 'error');
    return;
  }
  
  await chrome.storage.sync.set({
    apiKey,
    apiUrl,
    model,
    targetLang,
    concurrency,
    mergeSize,
    maxMergeChars,
    maxTextLength
  });
  
  showSaveStatus('✅ 设置已保存', 'success');
}

function showSaveStatus(message, type) {
  const el = document.getElementById('saveStatus');
  el.textContent = message;
  el.className = `save-status ${type}`;
  el.style.display = 'block';
  
  if (type === 'success') {
    setTimeout(() => {
      el.style.display = 'none';
    }, 3000);
  }
}

async function testConnection() {
  const resultEl = document.getElementById('testResult');
  const testBtn = document.getElementById('testBtn');
  
  const apiKey = document.getElementById('apiKey').value.trim();
  const apiUrl = document.getElementById('apiUrl').value.trim();
  const model = document.getElementById('model').value;
  
  if (!apiKey) {
    resultEl.innerHTML = '<span class="error">❌ 请先输入 API Key</span>';
    return;
  }
  
  testBtn.disabled = true;
  resultEl.innerHTML = '⏳ 测试中...';
  
  try {
    const response = await fetch(apiUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model: model,
        messages: [
          { role: 'user', content: 'Hello' }
        ],
        max_tokens: 5,
        stream: false
      })
    });
    
    if (response.ok) {
      const data = await response.json();
      resultEl.innerHTML = `<span class="success">✅ 连接成功！模型: ${data.model}，响应: "${data.choices[0].message.content}"</span>`;
    } else {
      const err = await response.text();
      resultEl.innerHTML = `<span class="error">❌ 连接失败 (${response.status}): ${err}</span>`;
    }
  } catch (err) {
    resultEl.innerHTML = `<span class="error">❌ 网络错误: ${err.message}</span>`;
  }
  
  testBtn.disabled = false;
}
