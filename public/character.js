(function () {
  const template = document.getElementById('char-row-template');
  const rowsContainer = document.getElementById('char-rows');
  const addRowBtn = document.getElementById('char-add-row');
  const sidebarListEl = document.getElementById('char-sidebar-list');
  const emptyStateEl = document.getElementById('char-empty-state');

  const DIRECTIONS = ['front', 'left', 'back'];
  const EMOTIONS = ['normal', 'happy', 'sad', 'shocked', 'angry', 'shy'];
  const MOOD_LABELS = { normal: '正常', happy: '开心', sad: '难过', shocked: '震惊', angry: '生气', shy: '害羞' };

  const rows = []; // controller objects, in display order
  let activeRow = null;

  function setStatus(el, text, isError = false) {
    el.textContent = text;
    el.classList.toggle('error', isError);
  }

  function persistRows() {
    const data = rows
      .map((r) => ({ characterId: r.characterId, selectedConceptFile: r.selectedConceptFile }))
      .filter((r) => r.characterId);
    localStorage.setItem('char.rows', JSON.stringify(data));
  }

  function persistActive() {
    localStorage.setItem('char.activeCharacterId', activeRow?.characterId || '');
  }

  function displayName(row, index) {
    return row.customName || `角色 #${index + 1}`;
  }

  function renumber() {
    rows.forEach((r, i) => {
      const name = displayName(r, i);
      r.titleEl.textContent = name;
      r.sidebarLabelEl.textContent = name;
    });
  }

  function startRename(row) {
    row.titleEl.style.display = 'none';
    row.renameBtn.style.display = 'none';
    row.titleInputEl.value = row.customName || '';
    row.titleInputEl.style.display = '';
    row.titleInputEl.focus();
    row.titleInputEl.select();
  }

  function cancelRename(row) {
    row.titleInputEl.style.display = 'none';
    row.titleEl.style.display = '';
    row.renameBtn.style.display = '';
  }

  async function saveRename(row) {
    const newName = row.titleInputEl.value.trim();
    cancelRename(row);
    if (newName === row.customName) return;

    if (!row.characterId) {
      // nothing generated yet for this row, so there's no server record to persist to
      row.customName = newName;
      renumber();
      return;
    }

    try {
      const res = await fetch(`/api/character/${row.characterId}/name`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: newName }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '重命名失败');
      row.customName = data.name;
      renumber();
    } catch (err) {
      setStatus(row.statusEl, err.message || '重命名失败，请重试', true);
    }
  }

  // ---------- left sidebar (second-level nav) ----------

  function createSidebarItem(row) {
    const item = document.createElement('div');
    item.className = 'sidebar-item';

    const thumb = document.createElement('div');
    thumb.className = 'thumb-placeholder';
    item.appendChild(thumb);

    const label = document.createElement('span');
    label.className = 'label';
    label.textContent = '角色';
    item.appendChild(label);

    item.addEventListener('click', () => setActiveRow(row));

    row.sidebarItemEl = item;
    row.sidebarThumbEl = thumb;
    row.sidebarLabelEl = label;
    return item;
  }

  function updateSidebarThumb(row, url) {
    const old = row.sidebarThumbEl;
    if (url) {
      const img = document.createElement('img');
      img.className = 'thumb';
      img.src = url;
      img.alt = '';
      old.replaceWith(img);
      row.sidebarThumbEl = img;
    } else if (old.tagName === 'IMG') {
      const placeholder = document.createElement('div');
      placeholder.className = 'thumb-placeholder';
      old.replaceWith(placeholder);
      row.sidebarThumbEl = placeholder;
    }
  }

  function setActiveRow(row) {
    activeRow = row;
    rows.forEach((r) => {
      r.rowEl.classList.toggle('active', r === row);
      r.sidebarItemEl.classList.toggle('active', r === row);
    });
    emptyStateEl.style.display = row ? 'none' : '';
    persistActive();
  }

  // ---------- Step 1: concept gallery ----------

  function conceptCard(row, concept) {
    const card = document.createElement('div');
    card.className = 'card';
    card.dataset.file = concept.file;
    if (concept.file === row.selectedConceptFile) card.classList.add('selected');

    const img = document.createElement('img');
    img.src = concept.url;
    img.alt = concept.prompt;
    card.appendChild(img);

    const deleteBtn = document.createElement('button');
    deleteBtn.className = 'delete-btn';
    deleteBtn.textContent = '×';
    deleteBtn.title = '删除这张';
    deleteBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      deleteConcept(row, concept, card);
    });
    card.appendChild(deleteBtn);

    const pickBtn = document.createElement('button');
    pickBtn.className = 'pick';
    pickBtn.textContent = concept.file === row.selectedConceptFile ? '✓ 已选定' : '选定这个';
    pickBtn.addEventListener('click', () => selectConcept(row, concept));
    card.appendChild(pickBtn);

    return card;
  }

  async function deleteConcept(row, concept, cardEl) {
    try {
      const res = await fetch(`/api/character/${row.characterId}/concept/${concept.file}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '删除失败');

      cardEl.remove();

      if (row.selectedConceptFile === concept.file) {
        row.selectedConceptFile = null;
        row.step2El.classList.add('disabled');
        row.step3El.classList.add('disabled');
        row.referenceImg.src = '';
        resetStep2(row);
        resetStep3(row);
        updateSidebarThumb(row, null);
      }
      persistRows();
    } catch (err) {
      setStatus(row.statusEl, err.message || '删除失败，请重试', true);
    }
  }

  function selectConcept(row, concept) {
    row.selectedConceptFile = concept.file;
    persistRows();

    row.galleryEl.querySelectorAll('.card').forEach((c) => {
      const isSelected = c.dataset.file === row.selectedConceptFile;
      c.classList.toggle('selected', isSelected);
      c.querySelector('.pick').textContent = isSelected ? '✓ 已选定' : '选定这个';
    });

    row.step2El.classList.remove('disabled');
    row.referenceImg.src = concept.url;
    resetStep2(row);
    updateSidebarThumb(row, concept.url);

    // front's "standing pose" is just the selected concept - show it immediately
    setStandingPreview(row.directions.front, concept.url);

    row.step3El.classList.remove('disabled');
    resetStep3(row);
  }

  function resetStep2(row) {
    DIRECTIONS.forEach((direction) => resetDirectionCard(row, direction));
    row.spriteResultEl.innerHTML = '';
    setStatus(row.spriteStatusEl, '');
    updateAssembleAutoState(row);
  }

  async function generateConcept(row) {
    const prompt = row.promptEl.value.trim();
    if (!prompt) {
      setStatus(row.statusEl, '请输入角色描述', true);
      return;
    }

    row.generateBtn.disabled = true;
    setStatus(row.statusEl, '生成中，一次生成 5 张供挑选，请稍候…（如同时有多个角色在生成，可能需要排队）');

    try {
      const res = await fetch('/api/character/concept', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          characterId: row.characterId,
          prompt,
          backgroundColor: row.bgEl.value,
          quality: row.qualityEl.value,
          theme: window.getProjectTheme ? window.getProjectTheme() : '',
          count: 5,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '生成失败');

      const isFirstGeneration = !row.characterId;
      row.characterId = data.characterId;
      row.step4El.classList.remove('disabled');
      row.step5El.classList.remove('disabled');
      persistRows();

      // if the user renamed this row before it had a characterId, sync that name now
      if (isFirstGeneration && row.customName) {
        fetch(`/api/character/${row.characterId}/name`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: row.customName }),
        }).catch(() => {});
      }

      data.concepts.forEach((concept) => row.galleryEl.appendChild(conceptCard(row, concept)));
      setStatus(row.statusEl, `生成完成，共 ${data.concepts.length} 张，满意的话点击图片下方"选定这个"进入下一步`);
    } catch (err) {
      setStatus(row.statusEl, err.message || '生成失败，请重试', true);
    } finally {
      row.generateBtn.disabled = false;
    }
  }

  // ---------- Step 2: direction wizard (front / left / back) ----------

  function setStandingPreview(card, url) {
    card.standingPreviewEl.innerHTML = '';
    if (!url) {
      const placeholder = document.createElement('div');
      placeholder.className = 'placeholder';
      placeholder.textContent = '尚未生成';
      card.standingPreviewEl.appendChild(placeholder);
      return;
    }
    const img = document.createElement('img');
    img.src = url;
    img.alt = `${card.direction} 站立图`;
    card.standingPreviewEl.appendChild(img);
  }

  function renderWalkframes(card, walkA, walkB) {
    card.walkframesEl.innerHTML = '';
    [
      [walkA, '迈步A'],
      [walkB, '迈步B'],
    ].forEach(([url, label]) => {
      const img = document.createElement('img');
      // re-confirming overwrites the same A.png/B.png filenames, so bust the browser's HTTP cache
      img.src = `${url}${url.includes('?') ? '&' : '?'}t=${Date.now()}`;
      img.alt = label;
      card.walkframesEl.appendChild(img);
    });
  }

  function resetDirectionCard(row, direction) {
    const card = row.directions[direction];
    card.confirmedFile = null;
    card.draftFile = null;
    card.cardEl.classList.remove('confirmed');
    card.walkframesEl.innerHTML = '';
    setStatus(card.statusEl, '');

    if (direction === 'front') {
      setStandingPreview(card, row.referenceImg.src || null);
      card.confirmBtn.disabled = false;
      card.confirmBtn.style.display = '';
    } else {
      setStandingPreview(card, null);
      card.generateStandingBtn.style.display = '';
      card.generateStandingBtn.textContent = direction === 'left' ? '生成侧面站立图' : '生成背面站立图';
      card.regenerateStandingBtn.style.display = 'none';
      card.confirmBtn.style.display = 'none';
    }
  }

  async function generateStanding(row, direction) {
    const card = row.directions[direction];
    card.generateStandingBtn.disabled = true;
    card.regenerateStandingBtn.disabled = true;
    setStatus(card.statusEl, '生成中，请稍候…');

    try {
      const res = await fetch('/api/character/standing', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          characterId: row.characterId,
          conceptFile: row.selectedConceptFile,
          direction,
          extraPrompt: row.extraPromptEl.value.trim(),
          quality: row.step2QualityEl.value,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '生成失败');

      card.draftFile = data.standing.file;
      setStandingPreview(card, data.standing.url);
      card.generateStandingBtn.style.display = 'none';
      card.regenerateStandingBtn.style.display = '';
      card.confirmBtn.style.display = '';
      setStatus(card.statusEl, '满意的话点击"确认"，不满意可以重新生成');
    } catch (err) {
      setStatus(card.statusEl, err.message || '生成失败，请重试', true);
    } finally {
      card.generateStandingBtn.disabled = false;
      card.regenerateStandingBtn.disabled = false;
    }
  }

  async function confirmDirection(row, direction) {
    const card = row.directions[direction];
    const standingFile = direction === 'front' ? row.selectedConceptFile : card.draftFile;
    if (!standingFile) {
      setStatus(card.statusEl, '请先生成站立图', true);
      return;
    }

    card.confirmBtn.disabled = true;
    setStatus(card.statusEl, '确认中，生成该方向的两张迈步图，请稍候…（如同时有多个任务，可能需要排队）');

    try {
      const res = await fetch('/api/character/direction/confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          characterId: row.characterId,
          direction,
          standingFile,
          extraPrompt: row.extraPromptEl.value.trim(),
          quality: row.step2QualityEl.value,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '生成失败');

      card.confirmedFile = standingFile;
      card.cardEl.classList.add('confirmed');
      renderWalkframes(card, data.walkA.url, data.walkB.url);
      setStatus(card.statusEl, '已确认');
      updateAssembleAutoState(row);
    } catch (err) {
      setStatus(card.statusEl, err.message || '生成失败，请重试', true);
    } finally {
      card.confirmBtn.disabled = false;
    }
  }

  function updateAssembleAutoState(row) {
    row.assembleAutoBtn.disabled = DIRECTIONS.some((d) => !row.directions[d].confirmedFile);
  }

  function renderSpritesheetResult(row, sheet) {
    row.spriteResultEl.innerHTML = '';
    const wrap = document.createElement('div');
    wrap.className = 'spritesheet-preview';

    const img = document.createElement('img');
    img.src = sheet.sheetUrl;
    img.alt = '4x4 行走精灵表';
    wrap.appendChild(img);

    const downloads = document.createElement('div');
    downloads.className = 'download-row';

    const sheetLink = document.createElement('a');
    sheetLink.href = sheet.sheetUrl;
    sheetLink.download = 'spritesheet_4x4.png';
    const sheetBtn = document.createElement('button');
    sheetBtn.className = 'secondary';
    sheetBtn.textContent = '下载整张精灵表';
    sheetLink.appendChild(sheetBtn);
    downloads.appendChild(sheetLink);

    const zipLink = document.createElement('a');
    zipLink.href = sheet.zipUrl;
    zipLink.download = 'spritesheet_export.zip';
    const zipBtn = document.createElement('button');
    zipBtn.textContent = '下载单帧 ZIP（16 张）';
    zipLink.appendChild(zipBtn);
    downloads.appendChild(zipLink);

    wrap.appendChild(downloads);
    row.spriteResultEl.appendChild(wrap);
  }

  async function assembleAuto(row) {
    row.assembleAutoBtn.disabled = true;
    setStatus(row.spriteStatusEl, '拼装中…');

    try {
      const res = await fetch('/api/character/sprite-assemble-auto', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ characterId: row.characterId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '生成失败');

      renderSpritesheetResult(row, data.spritesheet);
      setStatus(row.spriteStatusEl, '生成完成');

      // auto-generate the "normal" portrait so later emotions have a consistent baseline to build from
      generatePortrait(row, 'normal');
    } catch (err) {
      setStatus(row.spriteStatusEl, err.message || '生成失败，请重试', true);
    } finally {
      updateAssembleAutoState(row);
    }
  }

  // ---------- Step 3: emotion portraits ----------

  function setEmotionPreview(card, url) {
    card.previewEl.innerHTML = '';
    if (!url) {
      const placeholder = document.createElement('div');
      placeholder.className = 'placeholder';
      placeholder.textContent = '尚未生成';
      card.previewEl.appendChild(placeholder);
      return;
    }
    const img = document.createElement('img');
    // regenerating overwrites the same filename/URL, so bust the browser's HTTP cache
    img.src = `${url}${url.includes('?') ? '&' : '?'}t=${Date.now()}`;
    img.alt = card.emotion;
    card.previewEl.appendChild(img);
  }

  function resetStep3(row) {
    EMOTIONS.forEach((emotion) => {
      const card = row.emotions[emotion];
      card.cardEl.classList.remove('done');
      card.generateBtn.textContent = '生成';
      setEmotionPreview(card, null);
      setStatus(card.statusEl, '');
    });
  }

  async function generatePortrait(row, emotion) {
    const card = row.emotions[emotion];
    card.generateBtn.disabled = true;
    setStatus(card.statusEl, '生成中…');

    try {
      const res = await fetch('/api/character/portrait', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          characterId: row.characterId,
          conceptFile: row.selectedConceptFile,
          emotion,
          extraPrompt: row.portraitExtraEl.value.trim(),
          quality: row.portraitQualityEl.value,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '生成失败');

      setEmotionPreview(card, data.portrait.url);
      card.cardEl.classList.add('done');
      card.generateBtn.textContent = '重新生成';
      setStatus(card.statusEl, '');

      row.portraitUrls[emotion] = data.portrait.url;
      if (row.chatMood === emotion) renderMoodPortrait(row, emotion);
    } catch (err) {
      setStatus(card.statusEl, err.message || '生成失败，请重试', true);
    } finally {
      card.generateBtn.disabled = false;
    }
  }

  function buildEmotionCards(row) {
    const emotions = {};
    row.rowEl.querySelectorAll('.emotion-card').forEach((cardEl) => {
      const emotion = cardEl.dataset.emotion;
      const card = {
        emotion,
        cardEl,
        previewEl: cardEl.querySelector('.emotion-preview'),
        generateBtn: cardEl.querySelector('.emotion-generate-btn'),
        statusEl: cardEl.querySelector('.emotion-status'),
      };
      card.generateBtn.addEventListener('click', () => generatePortrait(row, emotion));
      emotions[emotion] = card;
    });
    return emotions;
  }

  // ---------- Step 4: life story ----------

  async function generateLifeStory(row) {
    row.lifeStoryGenerateBtn.disabled = true;
    setStatus(row.lifeStoryStatusEl, 'AI 撰写中…');

    try {
      const res = await fetch('/api/character/life-story/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          characterId: row.characterId,
          conceptFile: row.selectedConceptFile,
          seedPrompt: row.lifeStorySeedEl.value.trim(),
          theme: window.getProjectTheme ? window.getProjectTheme() : '',
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '生成失败');

      row.lifeStoryTextEl.value = data.lifeStory.text;
      setStatus(row.lifeStoryStatusEl, '生成完成，已自动保存');
    } catch (err) {
      setStatus(row.lifeStoryStatusEl, err.message || '生成失败，请重试', true);
    } finally {
      row.lifeStoryGenerateBtn.disabled = false;
    }
  }

  async function saveLifeStory(row) {
    if (!row.characterId) return;
    setStatus(row.lifeStorySaveStatusEl, '保存中…');

    try {
      const res = await fetch('/api/character/life-story', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ characterId: row.characterId, text: row.lifeStoryTextEl.value }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '保存失败');
      setStatus(row.lifeStorySaveStatusEl, '已保存');
    } catch (err) {
      setStatus(row.lifeStorySaveStatusEl, err.message || '保存失败，请重试', true);
    }
  }

  // ---------- Step 5: chat ----------

  function renderMoodPortrait(row, mood) {
    row.chatMood = mood;
    row.chatMoodLabelEl.textContent = `心情：${MOOD_LABELS[mood] || mood}`;

    const url = row.portraitUrls[mood] || row.portraitUrls.normal;
    row.chatMoodPortraitEl.innerHTML = '';
    if (url) {
      const img = document.createElement('img');
      img.src = url;
      img.alt = mood;
      row.chatMoodPortraitEl.appendChild(img);
    } else {
      const placeholder = document.createElement('div');
      placeholder.className = 'placeholder';
      placeholder.textContent = '还没有表情立绘（去 Step3 生成）';
      row.chatMoodPortraitEl.appendChild(placeholder);
    }
  }

  function renderIntimacy(row, intimacy) {
    row.chatIntimacyValueEl.textContent = intimacy;
    const pct = Math.abs(intimacy) / 2; // 0-100 -> 0-50% of the bar's width, growing from center
    row.chatIntimacyFillEl.style.width = `${pct}%`;
    if (intimacy >= 0) {
      row.chatIntimacyFillEl.style.left = '50%';
      row.chatIntimacyFillEl.style.background = 'var(--success)';
    } else {
      row.chatIntimacyFillEl.style.left = `${50 - pct}%`;
      row.chatIntimacyFillEl.style.background = '#e5484d';
    }
  }

  function appendChatMessage(row, role, text) {
    const bubble = document.createElement('div');
    bubble.className = `chat-bubble ${role === 'user' ? 'user' : 'npc'}`;
    bubble.textContent = text;
    row.chatMessagesEl.appendChild(bubble);
    row.chatMessagesEl.scrollTop = row.chatMessagesEl.scrollHeight;
  }

  async function sendChatMessage(row) {
    const message = row.chatInputEl.value.trim();
    if (!message) return;

    const hadOverride = !!row.chatPromptSystemEl.value.trim();

    row.chatInputEl.value = '';
    row.chatSendBtn.disabled = true;
    appendChatMessage(row, 'user', message);
    setStatus(row.chatStatusEl, '对方正在输入…');

    try {
      const res = await fetch('/api/character/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          characterId: row.characterId,
          message,
          theme: window.getProjectTheme ? window.getProjectTheme() : '',
          overrideSystemPrompt: row.chatPromptSystemEl.value.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '发送失败');

      appendChatMessage(row, 'npc', data.reply);
      renderMoodPortrait(row, data.mood);
      renderIntimacy(row, data.intimacy);
      // only overwrite the textarea in auto mode - if the user already took over with their own
      // edit, leave it alone (it's already exactly what was sent, no need to touch it)
      if (!hadOverride) row.chatPromptSystemEl.value = data.systemPrompt || '';
      row.chatPromptInputEl.textContent = JSON.stringify(data.sentInput || [], null, 2);
      setStatus(row.chatStatusEl, '');
    } catch (err) {
      setStatus(row.chatStatusEl, err.message || '发送失败，请重试', true);
    } finally {
      row.chatSendBtn.disabled = false;
      row.chatInputEl.focus();
    }
  }

  function clearPromptOverride(row) {
    row.chatPromptSystemEl.value = '';
    row.chatPromptSystemEl.classList.remove('overridden');
  }

  async function resetChat(row) {
    row.chatResetBtn.disabled = true;
    try {
      const res = await fetch('/api/character/chat/reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ characterId: row.characterId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '重置失败');

      row.chatMessagesEl.innerHTML = '';
      renderMoodPortrait(row, data.chat.mood);
      renderIntimacy(row, data.chat.intimacy);
      clearPromptOverride(row);
      row.chatPromptInputEl.textContent = '';
      setStatus(row.chatStatusEl, '');
    } catch (err) {
      setStatus(row.chatStatusEl, err.message || '重置失败，请重试', true);
    } finally {
      row.chatResetBtn.disabled = false;
    }
  }

  // ---------- row lifecycle ----------

  function buildDirectionCards(row) {
    const directions = {};
    row.rowEl.querySelectorAll('.direction-card').forEach((cardEl) => {
      const direction = cardEl.dataset.direction;
      const card = {
        direction,
        cardEl,
        standingPreviewEl: cardEl.querySelector('.direction-standing-preview'),
        statusEl: cardEl.querySelector('.direction-status'),
        walkframesEl: cardEl.querySelector('.direction-walkframes'),
        confirmBtn: cardEl.querySelector('.direction-confirm-btn'),
        generateStandingBtn: cardEl.querySelector('.direction-generate-standing-btn'),
        regenerateStandingBtn: cardEl.querySelector('.direction-regenerate-standing-btn'),
        confirmedFile: null,
        draftFile: null,
      };

      card.confirmBtn.addEventListener('click', () => confirmDirection(row, direction));
      if (card.generateStandingBtn) {
        card.generateStandingBtn.addEventListener('click', () => generateStanding(row, direction));
      }
      if (card.regenerateStandingBtn) {
        card.regenerateStandingBtn.addEventListener('click', () => generateStanding(row, direction));
      }

      directions[direction] = card;
    });
    return directions;
  }

  function addRow(existing) {
    const fragment = template.content.cloneNode(true);
    const rowEl = fragment.querySelector('.char-row');
    rowsContainer.appendChild(fragment);

    const row = {
      rowEl,
      characterId: existing?.characterId || null,
      selectedConceptFile: existing?.selectedConceptFile || null,
      customName: existing?.name || '',
      titleEl: rowEl.querySelector('.row-title'),
      titleInputEl: rowEl.querySelector('.row-title-input'),
      renameBtn: rowEl.querySelector('.rename-row'),
      promptEl: rowEl.querySelector('.row-prompt'),
      bgEl: rowEl.querySelector('.row-bg'),
      qualityEl: rowEl.querySelector('.row-quality'),
      generateBtn: rowEl.querySelector('.row-generate'),
      statusEl: rowEl.querySelector('.row-status'),
      galleryEl: rowEl.querySelector('.row-gallery'),
      step2El: rowEl.querySelector('.row-step2'),
      referenceImg: rowEl.querySelector('.row-reference-img'),
      extraPromptEl: rowEl.querySelector('.row-extra-prompt'),
      step2QualityEl: rowEl.querySelector('.row-step2-quality'),
      assembleAutoBtn: rowEl.querySelector('.row-assemble-auto'),
      spriteStatusEl: rowEl.querySelector('.row-sprite-status'),
      spriteResultEl: rowEl.querySelector('.row-sprite-result'),
      step3El: rowEl.querySelector('.row-step3'),
      portraitExtraEl: rowEl.querySelector('.row-portrait-extra'),
      portraitQualityEl: rowEl.querySelector('.row-portrait-quality'),
      step4El: rowEl.querySelector('.row-step4'),
      lifeStorySeedEl: rowEl.querySelector('.row-lifestory-seed'),
      lifeStoryTextEl: rowEl.querySelector('.row-lifestory-text'),
      lifeStoryGenerateBtn: rowEl.querySelector('.lifestory-generate-btn'),
      lifeStoryStatusEl: rowEl.querySelector('.lifestory-status'),
      lifeStorySaveBtn: rowEl.querySelector('.lifestory-save-btn'),
      lifeStorySaveStatusEl: rowEl.querySelector('.lifestory-save-status'),
      step5El: rowEl.querySelector('.row-step5'),
      chatMoodPortraitEl: rowEl.querySelector('.chat-mood-portrait'),
      chatMoodLabelEl: rowEl.querySelector('.chat-mood-label'),
      chatIntimacyValueEl: rowEl.querySelector('.chat-intimacy-value'),
      chatIntimacyFillEl: rowEl.querySelector('.chat-intimacy-fill'),
      chatMessagesEl: rowEl.querySelector('.chat-messages'),
      chatInputEl: rowEl.querySelector('.chat-input'),
      chatSendBtn: rowEl.querySelector('.chat-send-btn'),
      chatResetBtn: rowEl.querySelector('.chat-reset-btn'),
      chatStatusEl: rowEl.querySelector('.chat-status'),
      chatPromptSystemEl: rowEl.querySelector('.chat-prompt-system'),
      chatPromptInputEl: rowEl.querySelector('.chat-prompt-input'),
      chatPromptClearBtn: rowEl.querySelector('.chat-prompt-clear-btn'),
      portraitUrls: {},
      chatMood: 'normal',
    };
    row.directions = buildDirectionCards(row);
    row.emotions = buildEmotionCards(row);

    row.generateBtn.addEventListener('click', () => generateConcept(row));
    row.assembleAutoBtn.addEventListener('click', () => assembleAuto(row));
    row.lifeStoryGenerateBtn.addEventListener('click', () => generateLifeStory(row));
    row.lifeStorySaveBtn.addEventListener('click', () => saveLifeStory(row));
    row.lifeStoryTextEl.addEventListener('blur', () => saveLifeStory(row));
    row.chatSendBtn.addEventListener('click', () => sendChatMessage(row));
    row.chatInputEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') sendChatMessage(row);
    });
    row.chatResetBtn.addEventListener('click', () => resetChat(row));
    row.chatPromptClearBtn.addEventListener('click', () => clearPromptOverride(row));
    row.chatPromptSystemEl.addEventListener('input', () => {
      row.chatPromptSystemEl.classList.toggle('overridden', !!row.chatPromptSystemEl.value.trim());
    });
    rowEl.querySelector('.remove-row').addEventListener('click', () => removeRow(row));
    row.renameBtn.addEventListener('click', () => startRename(row));
    row.titleInputEl.addEventListener('blur', () => saveRename(row));
    row.titleInputEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') row.titleInputEl.blur();
      if (e.key === 'Escape') {
        row.titleInputEl.value = row.customName || '';
        cancelRename(row);
      }
    });

    sidebarListEl.appendChild(createSidebarItem(row));

    rows.push(row);
    renumber();
    return row;
  }

  function removeRow(row) {
    row.rowEl.remove();
    row.sidebarItemEl.remove();
    const idx = rows.indexOf(row);
    if (idx !== -1) rows.splice(idx, 1);
    renumber();
    persistRows();

    if (activeRow === row) {
      const next = rows[idx] || rows[idx - 1] || rows[0] || null;
      setActiveRow(next);
    }
  }

  async function rehydrateRow(saved) {
    try {
      const res = await fetch(`/api/character/${saved.characterId}`);
      if (!res.ok) return;
      const data = await res.json();
      const row = addRow({
        characterId: saved.characterId,
        selectedConceptFile: saved.selectedConceptFile,
        name: data.meta.name,
      });
      const base = `/outputs/characters/${saved.characterId}`;

      data.meta.concepts.forEach((concept) => {
        row.galleryEl.appendChild(conceptCard(row, { ...concept, url: `${base}/concepts/${concept.file}` }));
      });

      // life story, portraits (for chat mood) and chat are tied to the character, not to any one
      // concept, so they don't need Step2/3's per-concept gating
      row.step4El.classList.remove('disabled');
      row.lifeStorySeedEl.value = data.meta.lifeStory?.seedPrompt || '';
      row.lifeStoryTextEl.value = data.meta.lifeStory?.text || '';

      EMOTIONS.forEach((emotion) => {
        const portrait = data.meta.portraits && data.meta.portraits[emotion];
        if (portrait) row.portraitUrls[emotion] = `${base}/portraits/${portrait.file}`;
      });

      row.step5El.classList.remove('disabled');
      (data.meta.chat?.history || []).forEach((m) => appendChatMessage(row, m.role, m.content));
      renderMoodPortrait(row, data.meta.chat?.mood || 'normal');
      renderIntimacy(row, data.meta.chat?.intimacy || 0);

      if (!row.selectedConceptFile) return;
      const concept = data.meta.concepts.find((c) => c.file === row.selectedConceptFile);
      if (!concept) return;

      selectConcept(row, { ...concept, url: `${base}/concepts/${concept.file}` });

      DIRECTIONS.forEach((direction) => {
        const card = row.directions[direction];
        const confirmed = data.meta.confirmedStanding[direction];
        const walk = data.meta.walkFrames[direction];

        if (direction !== 'front') {
          const drafts = data.meta.standingDrafts[direction] || [];
          const latestDraft = drafts[drafts.length - 1];
          if (latestDraft) {
            card.draftFile = latestDraft.file;
            setStandingPreview(card, `${base}/spritesheet/standing/${direction}/${latestDraft.file}`);
            card.generateStandingBtn.style.display = 'none';
            card.regenerateStandingBtn.style.display = '';
            card.confirmBtn.style.display = '';
          }
        }

        if (confirmed && walk) {
          card.confirmedFile = confirmed.file;
          card.cardEl.classList.add('confirmed');
          const standingUrl =
            direction === 'front'
              ? `${base}/concepts/${confirmed.file}`
              : `${base}/spritesheet/standing/${direction}/${confirmed.file}`;
          setStandingPreview(card, standingUrl);
          renderWalkframes(
            card,
            `${base}/spritesheet/walkframes/${direction}/${walk.A}`,
            `${base}/spritesheet/walkframes/${direction}/${walk.B}`
          );
        }
      });
      updateAssembleAutoState(row);

      EMOTIONS.forEach((emotion) => {
        const portrait = data.meta.portraits && data.meta.portraits[emotion];
        if (!portrait) return;
        const card = row.emotions[emotion];
        setEmotionPreview(card, `${base}/portraits/${portrait.file}`);
        card.cardEl.classList.add('done');
        card.generateBtn.textContent = '重新生成';
      });

      const lastSheet = (data.meta.spritesheets || [])[data.meta.spritesheets.length - 1];
      if (lastSheet) {
        renderSpritesheetResult(row, {
          sheetUrl: `${base}/spritesheet/${lastSheet.sheetFile}`,
          zipUrl: `${base}/spritesheet/${lastSheet.zipFile}`,
        });
      }
    } catch {
      // ignore a single row's rehydrate failure; others still load
    }
  }

  async function init() {
    let saved = [];
    try {
      saved = JSON.parse(localStorage.getItem('char.rows') || '[]');
    } catch {
      saved = [];
    }

    if (saved.length === 0) {
      setActiveRow(addRow());
      return;
    }

    for (const entry of saved) {
      await rehydrateRow(entry);
    }

    const savedActiveId = localStorage.getItem('char.activeCharacterId');
    setActiveRow(rows.find((r) => r.characterId === savedActiveId) || rows[0] || null);
  }

  addRowBtn.addEventListener('click', () => setActiveRow(addRow()));

  init();
})();
