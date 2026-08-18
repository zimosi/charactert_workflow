const promptEl = document.getElementById('prompt');
const sizeEl = document.getElementById('size');
const qualityEl = document.getElementById('quality');
const countEl = document.getElementById('count');
const generateBtn = document.getElementById('generate');
const statusEl = document.getElementById('status');
const gridEl = document.getElementById('grid');

function setStatus(text, isError = false) {
  statusEl.textContent = text;
  statusEl.classList.toggle('error', isError);
}

function slugify(text) {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9一-龥]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'image';
}

async function generate() {
  const prompt = promptEl.value.trim();
  if (!prompt) {
    setStatus('请输入 prompt', true);
    return;
  }

  generateBtn.disabled = true;
  setStatus('生成中，请稍候…');
  gridEl.innerHTML = '';

  try {
    const res = await fetch('/api/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt,
        size: sizeEl.value,
        quality: qualityEl.value,
        n: Number(countEl.value),
      }),
    });

    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || '生成失败');
    }

    const baseName = slugify(prompt);
    data.images.forEach((dataUrl, i) => {
      const card = document.createElement('div');
      card.className = 'card';

      const img = document.createElement('img');
      img.src = dataUrl;
      img.alt = prompt;
      card.appendChild(img);

      const link = document.createElement('a');
      link.className = 'download';
      link.href = dataUrl;
      link.download = `${baseName}-${i + 1}.png`;
      link.textContent = '下载图片';
      card.appendChild(link);

      gridEl.appendChild(card);
    });

    setStatus(`完成，共生成 ${data.images.length} 张图片`);
  } catch (err) {
    setStatus(err.message || '生成失败，请重试', true);
  } finally {
    generateBtn.disabled = false;
  }
}

generateBtn.addEventListener('click', generate);
promptEl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
    generate();
  }
});
