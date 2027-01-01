

// The level list lives in the database (table public.levels). There are no built-in levels:
// a level appears only if the teacher created it, on every browser and device.
let globalClasses = [];
let levelsTableReady = true;   // false only if levels-migration.sql has not been run yet
let globalSubjects = [];
let globalStreams = [];
let selectedSubjectsCart = [];
let globalStudents = [];
let activeStudentId = null;

if (typeof pdfjsLib !== 'undefined') {
  pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
}

/* ==========================================
   LEVELS (saved in Supabase: public.levels)
   id   = the short code already stored in streams.class_level and subjects.class_level
   name = what the teacher sees; renaming changes the name only, never the id
   ========================================== */
const LEGACY_LEVELS_KEY = 'admin_global_classes';        // the old browser-only list (read once, never deleted)
const LEGACY_IMPORT_DONE_KEY = 'admin_levels_import_done';
const LEVELS_TABLE_MISSING_MESSAGE =
  'The levels table has not been created in Supabase yet.\n\n' +
  'Run levels-migration.sql in the Supabase SQL Editor, then reload this page.\n\n' +
  'Until then, levels are shown from your existing streams and subjects, and adding, renaming or deleting levels is switched off.';

function prettyLevelName(id) {
  if (id === 'bachelor') return 'Bachelor Level';
  return String(id).replace(/_/g, ' ').replace(/\b\w/g, ch => ch.toUpperCase());
}

function nextLevelOrder() {
  return globalClasses.reduce((max, l) => Math.max(max, Number(l.display_order) || 0), 0) + 1;
}

function sortLevels() {
  globalClasses.sort((a, b) =>
    (Number(a.display_order) || 0) - (Number(b.display_order) || 0) ||
    String(a.name).localeCompare(String(b.name)));
}

// Load the level list from the database. Never uses built-in defaults or browser storage.
// Needs globalStreams and globalSubjects to be loaded first.
async function fetchLevels() {
  const { data, error } = await supabaseClient
    .from('levels')
    .select('id, name, display_order, created_at')
    .order('display_order', { ascending: true })
    .order('created_at', { ascending: true });

  if (error) {
    levelsTableReady = false;
    globalClasses = [];
    console.error('Could not load levels:', error);
    alert(LEVELS_TABLE_MISSING_MESSAGE);
  } else {
    levelsTableReady = true;
    globalClasses = data || [];
  }

  // Safety net: a level that streams or subjects already use must always be reachable,
  // even if nobody created it in the levels table.
  const known = new Set(globalClasses.map(l => l.id));
  const used = new Set();
  globalStreams.forEach(s => { if (s.class_level) used.add(s.class_level); });
  globalSubjects.forEach(s => { if (s.class_level) used.add(s.class_level); });

  const missing = [...used].filter(id => !known.has(id));
  if (missing.length) {
    const start = nextLevelOrder();
    const rows = missing.map((id, i) => ({ id, name: prettyLevelName(id), display_order: start + i }));
    if (levelsTableReady) {
      const { error: saveError } = await supabaseClient
        .from('levels')
        .upsert(rows, { onConflict: 'id', ignoreDuplicates: true });
      if (saveError) console.warn('Could not register existing levels:', saveError);
    }
    rows.forEach(r => globalClasses.push(r));
  }
  sortLevels();
}

// ONE-TIME rescue: levels (and names) that exist only in this browser's old list.
// It asks before saving anything, and never deletes the old list.
async function importLevelsFromThisBrowser() {
  if (!levelsTableReady) return;
  if (localStorage.getItem(LEGACY_IMPORT_DONE_KEY)) return;

  let local = null;
  try { local = JSON.parse(localStorage.getItem(LEGACY_LEVELS_KEY) || 'null'); } catch (e) { local = null; }
  if (!Array.isArray(local) || !local.length) return;

  const items = local.filter(l => l && typeof l.id === 'string' && l.id && typeof l.name === 'string' && l.name.trim());
  const byId = new Map(globalClasses.map(l => [l.id, l]));
  let changed = false;

  for (const item of items) {
    const name = item.name.trim().slice(0, 80);
    const saved = byId.get(item.id);

    if (!saved) {
      const inUse = globalStreams.some(s => s.class_level === item.id);
      const ok = confirm(
        'This browser has a level that is not saved online yet:\n\n' +
        '"' + name + '"' + (inUse ? '' : '  (it has no streams yet)') + '\n\n' +
        'Save it to the database so it appears on every device?');
      if (!ok) continue;
      const row = { id: item.id, name, display_order: nextLevelOrder() };
      const { error } = await supabaseClient.from('levels').insert([row]);
      if (error) { alert('Could not save "' + name + '": ' + error.message); continue; }
      globalClasses.push(row);
      byId.set(row.id, row);
      changed = true;
    } else if (saved.name !== name) {
      const ok = confirm(
        'The saved name of this level is "' + saved.name + '", but this browser has it as "' + name + '".\n\n' +
        'Use "' + name + '" everywhere?');
      if (!ok) continue;
      const { error } = await supabaseClient.from('levels').update({ name }).eq('id', saved.id);
      if (error) { alert('Could not rename: ' + error.message); continue; }
      saved.name = name;
      changed = true;
    }
  }

  localStorage.setItem(LEGACY_IMPORT_DONE_KEY, new Date().toISOString());   // do not ask again; the old list stays as a backup
  if (changed) {
    sortLevels();
    populateClassDropdowns();
  }
}

async function initAdmin() {
  await fetchStreamsAndSubjects();
  await fetchLevels();
  await fetchStudents();
  populateClassDropdowns();
  await fetchAndRenderFeedback();
  if (window.AdminQuiz) window.AdminQuiz.init();   // quiz cards (admin-quiz.js)
  await importLevelsFromThisBrowser();
}

function populateClassDropdowns() {
  const dropdownIds = ['mgr-class', 'stu-class', 'upload-class', 'add-sub-class'];

  dropdownIds.forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;

    const currentVal = el.value;
    el.innerHTML = '<option value="">-- Select Class --</option>';

    globalClasses.forEach(cls => {
      const opt = document.createElement('option');
      opt.value = cls.id;
      opt.textContent = cls.name;
      el.appendChild(opt);
    });

    if (currentVal) el.value = currentVal;
  });
}

/* Helper: Convert ArrayBuffer to Base64 */
function arrayBufferToBase64(buffer) {
  let binary = '';
  const bytes = new Uint8Array(buffer);
  const len = bytes.byteLength;
  for (let i = 0; i < len; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return window.btoa(binary);
}

/* ==========================================
   Hierarchy & Dynamic Streams/Classes Manager
   ========================================== */

async function fetchStreamsAndSubjects() {
  const { data: streams, error: streamsError } = await supabaseClient.from('streams').select('*');
  const { data: subjects, error: subjectsError } = await supabaseClient.from('subjects').select('*');

  if (streamsError || subjectsError) {
    console.error('Could not load streams/subjects:', streamsError || subjectsError);
    alert('Could not load streams or subjects: ' + (streamsError || subjectsError).message);
  }

  globalStreams = streams || [];

  // The subjects table is the source of truth: it is what students read. This list used to be built from
  // hierarchy_nodes, which silently dropped every subject that has no matching node (so they could not be
  // opened, uploaded to, or assigned from this dashboard).
  globalSubjects = (subjects || [])
    .map(sub => ({ ...sub, subject_name: sub.subject_name || '' }))
    .sort((a, b) => String(a.subject_name).localeCompare(String(b.subject_name), undefined, { numeric: true }));
}

function handleClassChange(prefix) {
  const classVal = document.getElementById(`${prefix}-class`).value;
  const streamSelect = document.getElementById(`${prefix}-stream`);
  const semesterGroup = document.getElementById(`${prefix}-semester-group`);

  streamSelect.innerHTML = '<option value="">-- Select Stream --</option>';
  streamSelect.disabled = !classVal;

  if (prefix === 'mgr') {
    const addStreamBtn = document.getElementById('mgr-add-stream-btn');
    const addSubjectBtn = document.getElementById('mgr-add-subject-btn');
    if (addStreamBtn) addStreamBtn.disabled = !classVal;
    if (addSubjectBtn) addSubjectBtn.disabled = true;
    document.getElementById('mgr-subject-list').innerHTML = 
      '<p style="color:var(--text-muted); font-size:0.85rem; padding: 10px; text-align: center;">Select hierarchy above to list and manage subjects.</p>';
  } else if (prefix === 'stu') {
    document.getElementById('stu-subject-picklist').innerHTML = 
      '<p style="color:var(--text-muted); font-size:0.85rem; padding: 10px; text-align: center;">Select Level and Stream above to view available subjects.</p>';
  } else if (prefix === 'upload') {
    const uploadSubject = document.getElementById('upload-subject');
    uploadSubject.innerHTML = '<option value="">-- Select Hierarchy First --</option>';
    uploadSubject.disabled = true;
  }

  if (classVal === 'bachelor') {
    if (semesterGroup) semesterGroup.classList.remove('hidden');
  } else {
    if (semesterGroup) semesterGroup.classList.add('hidden');
    const semSelect = document.getElementById(`${prefix}-semester`);
    if (semSelect) semSelect.value = '';
  }

  if (!classVal) return;

  const filteredStreams = globalStreams.filter(s => s.class_level === classVal);
  filteredStreams.forEach(stream => {
    const opt = document.createElement('option');
    opt.value = stream.id;
    opt.textContent = stream.stream_name;
    streamSelect.appendChild(opt);
  });
}

function handleStreamChange(prefix) {
  const classVal = document.getElementById(`${prefix}-class`).value;
  const streamId = document.getElementById(`${prefix}-stream`).value;

  if (prefix === 'mgr') {
    const addSubjectBtn = document.getElementById('mgr-add-subject-btn');
    if (addSubjectBtn) addSubjectBtn.disabled = !streamId;
    if (classVal !== 'bachelor') {
      loadManagerSubjects();
    }
  } else if (prefix === 'stu') {
    loadAvailableSubjects('stu');
  } else if (prefix === 'upload') {
    if (classVal !== 'bachelor') {
      loadUploadSubjects();
    }
  }
}

/* Persistent Dynamic Class Handlers */
async function promptAddNewClass() {
  if (!levelsTableReady) return alert(LEVELS_TABLE_MISSING_MESSAGE);

  const name = prompt("Enter New Level / Class Name (e.g. Master Level, Diploma):");
  if (!name || !name.trim()) return;

  const cleanName = name.trim();
  const val = cleanName.toLowerCase().replace(/[^a-z0-9]/g, '_');

  if (/^_*$/.test(val)) {
    return alert('Please use at least one English letter or number in the level name.');
  }
  if (globalClasses.some(c => c.id === val)) {
    return alert('Level already exists.');
  }

  const row = { id: val, name: cleanName, display_order: nextLevelOrder() };
  const { error } = await supabaseClient.from('levels').insert([row]);
  if (error) return alert(`Could not save the level: ${error.message}`);

  globalClasses.push(row);
  sortLevels();
  populateClassDropdowns();

  document.getElementById('mgr-class').value = val;
  handleClassChange('mgr');
}

async function renameSelectedClass() {
  if (!levelsTableReady) return alert(LEVELS_TABLE_MISSING_MESSAGE);

  const classVal = document.getElementById('mgr-class').value;
  if (!classVal) return alert('Please select a Class / Level to rename.');

  const clsObj = globalClasses.find(c => c.id === classVal);
  const newName = prompt('Enter new Level / Class Name:', clsObj ? clsObj.name : '');
  if (!newName || !newName.trim() || !clsObj) return;

  // Only the display name changes. The id is what streams and subjects point to, so it must never change.
  const { data, error } = await supabaseClient
    .from('levels')
    .update({ name: newName.trim() })
    .eq('id', classVal)
    .select();

  if (error) return alert(`Could not rename the level: ${error.message}`);
  if (!data || data.length === 0) return alert('The rename was not saved. Please sign in again and retry.');

  clsObj.name = newName.trim();
  populateClassDropdowns();
  document.getElementById('mgr-class').value = classVal;
  alert('✅ Level updated!');
}

async function deleteSelectedClass() {
  if (!levelsTableReady) return alert(LEVELS_TABLE_MISSING_MESSAGE);

  const classVal = document.getElementById('mgr-class').value;
  if (!classVal) return alert('Please select a Class / Level to delete.');

  const clsObj = globalClasses.find(c => c.id === classVal);
  const levelName = clsObj ? clsObj.name : classVal;

  try {
    // Ask the database what this level still holds (not the screen, which could be out of date).
    const [streamCount, subjectCount] = await Promise.all([
      supabaseClient.from('streams').select('id', { count: 'exact', head: true }).eq('class_level', classVal),
      supabaseClient.from('subjects').select('id', { count: 'exact', head: true }).eq('class_level', classVal)
    ]);
    if (streamCount.error || subjectCount.error) throw (streamCount.error || subjectCount.error);

    if ((streamCount.count || 0) > 0 || (subjectCount.count || 0) > 0) {
      return alert(
        `"${levelName}" still contains ${streamCount.count || 0} stream(s) and ${subjectCount.count || 0} subject(s).\n\n` +
        'A level with content cannot be deleted here, because that would also delete the books, ' +
        'the students\' access and their notes.\n\n' +
        'Remove or move the content first, then delete the empty level.');
    }

    if (!confirm(`Delete the empty level "${levelName}"?`)) return;

    const { data, error } = await supabaseClient.from('levels').delete().eq('id', classVal).select();
    if (error) throw error;
    if (!data || data.length === 0) throw new Error('Nothing was deleted. Please sign in again and retry.');

    globalClasses = globalClasses.filter(c => c.id !== classVal);
    populateClassDropdowns();
    handleClassChange('mgr');
    alert('✅ Empty level removed.');
  } catch (err) {
    alert(`Error deleting level: ${err.message}`);
  }
}

async function promptAddNewStream() {
  const classVal = document.getElementById('mgr-class').value;
  if (!classVal) return alert('Please select a Level / Class first.');

  const streamName = prompt('Enter New Stream / Faculty Name:');
  if (!streamName || !streamName.trim()) return;

  const cleanStreamName = streamName.trim().toLowerCase().replace(/[^a-z0-9]/g, '_');
  const streamId = `${classVal}-${cleanStreamName}`;

  try {
    const { error } = await supabaseClient
      .from('streams')
      .upsert([{ id: streamId, class_level: classVal, stream_name: streamName.trim() }]);

    if (error) throw error;

    alert(`✅ Stream "${streamName}" added successfully!`);
    await fetchStreamsAndSubjects();
    handleClassChange('mgr');
    document.getElementById('mgr-stream').value = streamId;
    handleStreamChange('mgr');

  } catch (err) {
    alert(`Error adding stream: ${err.message}`);
  }
}

async function promptAddNewSubject() {
  const classVal = document.getElementById('mgr-class').value;
  const streamId = document.getElementById('mgr-stream').value;
  const semVal = document.getElementById('mgr-semester').value;

  if (!classVal || !streamId) {
    return alert('Please select Class and Stream first.');
  }

  if (classVal === 'bachelor' && !semVal) {
    return alert('Please select a Semester for Bachelor level.');
  }

  const subjectName = prompt('Enter New Subject Name:');
  if (!subjectName || !subjectName.trim()) return;

  const priceInput = prompt('Enter Course Price in NPR (Enter 0 for Free):', '0');
  const priceNpr = parseFloat(priceInput) || 0;

  const cleanSubjectName = subjectName.trim().toLowerCase().replace(/[^a-z0-9]/g, '_');
  const rawSubjectId = classVal === 'bachelor'
    ? `${streamId}-${semVal}-${cleanSubjectName}`
    : `${streamId}-${cleanSubjectName}`;

  try {
    // Insert into hierarchy_nodes
    await supabaseClient
      .from('hierarchy_nodes')
      .upsert([{
        id: rawSubjectId,
        node_name: subjectName.trim(),
        node_type: 'subject',
        pdf_storage_path: '',
        total_pages: 0
      }]);

    // Insert into subjects
    const { error } = await supabaseClient
      .from('subjects')
      .upsert([{
        id: rawSubjectId,
        subject_name: subjectName.trim(),
        pdf_storage_path: '',
        class_level: classVal,
        stream_id: streamId,
        semester: classVal === 'bachelor' ? semVal : null,
        price_npr: priceNpr,
        is_free: priceNpr === 0
      }]);

    if (error) throw error;

    alert(`✅ Subject "${subjectName}" created with price NPR ${priceNpr}!`);
    await fetchStreamsAndSubjects();
    loadManagerSubjects();

  } catch (err) {
    alert(`Error adding subject: ${err.message}`);
  }
}

function loadManagerSubjects() {
  const classVal = document.getElementById('mgr-class').value;
  const streamId = document.getElementById('mgr-stream').value;
  const semVal = document.getElementById('mgr-semester').value;
  const listContainer = document.getElementById('mgr-subject-list');

  listContainer.innerHTML = '';

  if (!classVal || !streamId || (classVal === 'bachelor' && !semVal)) {
    listContainer.innerHTML = '<p style="color:var(--text-muted); font-size:0.85rem; padding: 10px; text-align: center;">Complete level, stream, and semester selections above.</p>';
    return;
  }

  const filtered = globalSubjects.filter(sub => {
    const matchClass = sub.class_level === classVal;
    const matchStream = sub.stream_id === streamId;
    const matchSem = classVal === 'bachelor' ? sub.semester === semVal : true;
    return matchClass && matchStream && matchSem;
  });

  if (filtered.length === 0) {
    listContainer.innerHTML = '<p style="color:var(--text-muted); font-size:0.85rem; padding: 10px; text-align: center;">No subjects found under this selection. Click ➕ Add Subject above to create one.</p>';
    return;
  }

  filtered.forEach(sub => {
    const item = document.createElement('div');
    item.className = 'picklist-item';
    item.innerHTML = `
      <div class="picklist-title">
        <b>${sub.subject_name || sub.node_name}</b>
        <span class="picklist-tag">${sub.class_level || 'N/A'} | ${sub.semester || 'All'} | NPR ${sub.price_npr || 0} (${sub.total_pages || 0} Pages)</span>
      </div>
      <div style="display:flex; gap:6px;">
        <button type="button" style="padding:4px 8px; font-size:0.75rem; width: auto;" onclick="editSubjectPrice('${sub.id}', ${sub.price_npr || 0})">💰 Price</button>
        <button type="button" style="padding:4px 8px; font-size:0.75rem; width: auto;" onclick="renameSubject('${sub.id}', '${sub.subject_name || sub.node_name}')">✏️ Rename</button>
        <button type="button" class="btn-danger" style="padding:4px 8px; font-size:0.75rem; width: auto;" onclick="deleteSubject('${sub.id}', '${sub.subject_name || sub.node_name}')">🗑️ Remove</button>
      </div>
    `;
    listContainer.appendChild(item);
  });
}

async function editSubjectPrice(subjectId, currentPrice) {
  const newPriceInput = prompt('Enter new Price in NPR (0 for Free):', currentPrice);
  if (newPriceInput === null) return;

  const newPrice = parseFloat(newPriceInput);
  if (isNaN(newPrice) || newPrice < 0) {
    return alert('Invalid price entered.');
  }

  const { error } = await supabaseClient
    .from('subjects')
    .update({ 
      price_npr: newPrice,
      is_free: newPrice === 0 
    })
    .eq('id', subjectId);

  if (error) {
    alert(`Error updating price: ${error.message}`);
  } else {
    alert(`✅ Price updated successfully! New Price: NPR ${newPrice}`);
    await fetchStreamsAndSubjects();
    loadManagerSubjects();
  }
}

async function renameSelectedStream() {
  const streamId = document.getElementById('mgr-stream').value;
  if (!streamId) return alert('Select a stream first.');

  const streamObj = globalStreams.find(s => s.id === streamId);
  const newName = prompt('Enter new Stream / Faculty name:', streamObj ? streamObj.stream_name : '');

  if (newName && newName.trim()) {
    const { error } = await supabaseClient
      .from('streams')
      .update({ stream_name: newName.trim() })
      .eq('id', streamId);

    if (error) alert(`Error: ${error.message}`);
    else {
      alert('✅ Stream renamed successfully!');
      await fetchStreamsAndSubjects();
      const currentClass = document.getElementById('mgr-class').value;
      handleClassChange('mgr');
      document.getElementById('mgr-class').value = currentClass;
      document.getElementById('mgr-stream').value = streamId;
    }
  }
}

async function deleteSelectedStream() {
  const streamId = document.getElementById('mgr-stream').value;
  if (!streamId) return alert('Select a stream first.');

  if (!confirm('🚨 Are you sure? Deleting a stream will remove ALL subjects attached to it!')) return;

  try {
    const { data: subs } = await supabaseClient.from('subjects').select('id').eq('stream_id', streamId);
    if (subs && subs.length > 0) {
      const subIds = subs.map(s => s.id);
      await supabaseClient.from('student_courses').delete().in('subject_id', subIds);
      await supabaseClient.from('hierarchy_nodes').delete().in('id', subIds);
      await supabaseClient.from('subjects').delete().eq('stream_id', streamId);
    }

    const { error } = await supabaseClient.from('streams').delete().eq('id', streamId);
    if (error) throw error;

    alert('✅ Stream deleted successfully!');
    await fetchStreamsAndSubjects();
    handleClassChange('mgr');
  } catch (err) {
    alert(`Error deleting stream: ${err.message}`);
  }
}

async function renameSubject(subjectId, currentName) {
  const newName = prompt('Enter new Subject Name:', currentName);
  if (newName && newName.trim() && newName !== currentName) {
    await supabaseClient
      .from('hierarchy_nodes')
      .update({ node_name: newName.trim() })
      .eq('id', subjectId);

    const { error } = await supabaseClient
      .from('subjects')
      .update({ subject_name: newName.trim() })
      .eq('id', subjectId);

    if (error) alert(`Error: ${error.message}`);
    else {
      alert('✅ Subject renamed successfully!');
      await fetchStreamsAndSubjects();
      loadManagerSubjects();
    }
  }
}

async function deleteSubject(subjectId, subjectName) {
  if (!confirm(`🚨 Delete "${subjectName}"? Students enrolled in this course will lose access.`)) return;

  try {
    await supabaseClient.from('student_courses').delete().eq('subject_id', subjectId);
    await supabaseClient.from('hierarchy_nodes').delete().eq('id', subjectId);

    const { error } = await supabaseClient.from('subjects').delete().eq('id', subjectId);
    if (error) throw error;

    alert(`✅ Subject "${subjectName}" removed.`);
    await fetchStreamsAndSubjects();
    loadManagerSubjects();
  } catch (err) {
    alert(`Error removing subject: ${err.message}`);
  }
}

function loadAvailableSubjects(prefix) {
  const classVal = document.getElementById('stu-class').value;
  const streamId = document.getElementById('stu-stream').value;
  const semesterVal = document.getElementById('stu-semester').value;
  const picklist = document.getElementById('stu-subject-picklist');

  picklist.innerHTML = '';

  if (!classVal || !streamId || (classVal === 'bachelor' && !semesterVal)) {
    picklist.innerHTML = '<p style="color:var(--text-muted); font-size:0.85rem; padding: 10px; text-align: center;">Complete level, stream, and semester selections above.</p>';
    return;
  }

  const filtered = globalSubjects.filter(sub => {
    const matchClass = sub.class_level === classVal;
    const matchStream = sub.stream_id === streamId;
    const matchSem = classVal === 'bachelor' ? sub.semester === semesterVal : true;
    return matchClass && matchStream && matchSem;
  });

  if (filtered.length === 0) {
    picklist.innerHTML = '<p style="color:var(--text-muted); font-size:0.85rem; padding: 10px; text-align: center;">No subjects found for this selection.</p>';
    return;
  }

  const streamObj = globalStreams.find(s => s.id === streamId);
  const streamName = streamObj ? streamObj.stream_name : '';

  filtered.forEach(subject => {
    const isAdded = selectedSubjectsCart.some(s => s.id === subject.id);
    
    const item = document.createElement('div');
    item.className = `picklist-item ${isAdded ? 'added' : ''}`;
    
    const tagInfo = classVal === 'bachelor' ? `${streamName} | ${semesterVal} Sem` : `${streamName}`;

    item.innerHTML = `
      <div class="picklist-title">
        ${subject.subject_name || subject.node_name}
        <span class="picklist-tag">${tagInfo} | NPR ${subject.price_npr || 0}</span>
      </div>
      <button type="button" class="btn-toggle-add ${isAdded ? 'added' : ''}" onclick="toggleSubjectCart('${subject.id}')">
        ${isAdded ? '✓ Added' : '➕ Add'}
      </button>
    `;

    picklist.appendChild(item);
  });
}

function toggleSubjectCart(subjectId) {
  const subject = globalSubjects.find(s => s.id === subjectId);
  if (!subject) return;

  const index = selectedSubjectsCart.findIndex(s => s.id === subjectId);
  if (index > -1) {
    selectedSubjectsCart.splice(index, 1);
  } else {
    const streamObj = globalStreams.find(s => s.id === subject.stream_id);
    selectedSubjectsCart.push({
      ...subject,
      stream_name: streamObj ? streamObj.stream_name : ''
    });
  }

  renderCart();
  loadAvailableSubjects('stu');
}

function renderCart() {
  const cartContainer = document.getElementById('stu-cart-container');
  cartContainer.innerHTML = '';

  if (selectedSubjectsCart.length === 0) {
    cartContainer.innerHTML = '<p style="color:var(--text-muted); font-size:0.85rem; padding: 10px; text-align: center;">No subjects added yet. Use the ➕ buttons above to add subjects.</p>';
    return;
  }

  selectedSubjectsCart.forEach(subject => {
    const badge = document.createElement('div');
    badge.className = 'cart-badge';
    
    const metaTag = subject.class_level === 'bachelor' 
      ? `${subject.stream_name} - ${subject.semester} Sem` 
      : `${subject.stream_name}`;

    badge.innerHTML = `
      <span>🏷️ <b>${subject.subject_name || subject.node_name}</b> <small>(${metaTag} - NPR ${subject.price_npr || 0})</small></span>
      <span class="cart-badge-remove" onclick="toggleSubjectCart('${subject.id}')">✕</span>
    `;
    
    cartContainer.appendChild(badge);
  });
}

function loadUploadSubjects() {
  const classVal = document.getElementById('upload-class').value;
  const streamId = document.getElementById('upload-stream').value;
  const semesterVal = document.getElementById('upload-semester').value;
  const uploadSubject = document.getElementById('upload-subject');

  uploadSubject.innerHTML = '<option value="">-- Select Subject --</option>';

  if (!classVal || !streamId || (classVal === 'bachelor' && !semesterVal)) {
    uploadSubject.disabled = true;
    return;
  }

  const filtered = globalSubjects.filter(sub => {
    const matchClass = sub.class_level === classVal;
    const matchStream = sub.stream_id === streamId;
    const matchSem = classVal === 'bachelor' ? sub.semester === semesterVal : true;
    return matchClass && matchStream && matchSem;
  });

  filtered.forEach(subject => {
    const opt = document.createElement('option');
    opt.value = subject.id;
    opt.textContent = `${subject.subject_name || subject.node_name} (NPR ${subject.price_npr || 0})`;
    uploadSubject.appendChild(opt);
  });

  uploadSubject.disabled = false;
}

document.getElementById('account-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  
  const name = document.getElementById('stu-name').value.trim();
  const phone = document.getElementById('stu-phone').value.trim();
  const username = document.getElementById('stu-username').value.trim();
  const password = document.getElementById('stu-password').value.trim();
  const display = document.getElementById('account-status-display');

  if (selectedSubjectsCart.length === 0) {
    alert('Please select at least one subject to enroll the student.');
    return;
  }

  display.style.color = 'var(--text-muted)';
  display.textContent = 'Processing student account and subject enrollments...';

  try {
    let { data: student, error } = await supabaseClient
      .from('students')
      .insert([{ 
        username, 
        password, 
        full_name: name, 
        phone_number: phone,
        active_session_token: null 
      }])
      .select()
      .single();

    if (error && error.code === '23505') { 
      const { data: existing, error: fetchErr } = await supabaseClient
        .from('students')
        .select('*')
        .eq('username', username)
        .single();
      
      if (fetchErr || !existing) throw new Error('Could not fetch existing account.');
      student = existing;
    } else if (error) {
      throw error;
    }

    const courseMappings = selectedSubjectsCart.map(sub => ({
      student_id: student.id,
      subject_id: sub.id
    }));

    const { data: existingCourses } = await supabaseClient
      .from('student_courses')
      .select('subject_id')
      .eq('student_id', student.id);

    const existingSubjectIds = new Set((existingCourses || []).map(c => c.subject_id));
    const newEnrollments = courseMappings.filter(m => !existingSubjectIds.has(m.subject_id));

    if (newEnrollments.length > 0) {
      const { error: enrollError } = await supabaseClient
        .from('student_courses')
        .insert(newEnrollments);

      if (enrollError) throw enrollError;
    }

    display.style.color = 'var(--success)';
    display.innerHTML = `✅ Success! Student Enrolled into ${selectedSubjectsCart.length} Subject(s).<br>Username: <b>${username}</b> | Password: <b>${password}</b>`;
    
    e.target.reset();
    selectedSubjectsCart = [];
    renderCart();
    handleClassChange('stu');
    await fetchStudents();

  } catch (err) {
    console.error(err);
    display.style.color = 'var(--danger)';
    display.textContent = `Error: ${err.message || 'Could not process enrollment.'}`;
  }
});

/* ==========================================
   DIRECT GOOGLE DRIVE CHUNKED UPLOAD PIPELINE
   ========================================== */

async function handleDocumentUpdate(qualityMode = 'auto') {
  const subjectId = document.getElementById('upload-subject').value;
  const mode = document.getElementById('update-mode').value;
  const fileInput = document.getElementById('file-input');
  const statusDiv = document.getElementById('upload-status');
  const progressContainer = document.getElementById('progress-container');
  const progressBar = document.getElementById('progress-bar');

  if (!subjectId || !fileInput.files[0]) {
    alert('Please select a subject and a file.');
    return;
  }

  const newFile = fileInput.files[0];
  statusDiv.style.color = 'var(--text-main)';
  statusDiv.textContent = `⏳ Pre-processing document for instant-load web view...`;
  if (progressContainer) progressContainer.classList.remove('hidden');
  if (progressBar) progressBar.style.width = '5%';

  try {
    const newFileBuffer = await newFile.arrayBuffer();
    let sourceDoc;

    // Normalize Images to PDF or load existing PDF
    if (newFile.type.includes('image')) {
      sourceDoc = await PDFLib.PDFDocument.create();
      let image = newFile.type.includes('png') ? await sourceDoc.embedPng(newFileBuffer) : await sourceDoc.embedJpg(newFileBuffer);
      const page = sourceDoc.addPage(PDFLib.PageSizes.A4);
      const { width, height } = page.getSize();
      const dims = image.scaleToFit(width - 40, height - 40);
      page.drawImage(image, {
        x: (width - dims.width) / 2,
        y: (height - dims.height) / 2,
        width: dims.width,
        height: dims.height,
      });
    } else {
      sourceDoc = await PDFLib.PDFDocument.load(newFileBuffer, { ignoreEncryption: true });
    }

    const totalNewPages = sourceDoc.getPageCount();
    const CHUNK_SIZE = 10; // First 10 pages load instantly for user
    const chunkDataArray = [];

    // 1. Split PDF into optimized chunks
    for (let i = 0; i < totalNewPages; i += CHUNK_SIZE) {
      statusDiv.textContent = `⏳ Segmenting local chunk ${Math.floor(i/CHUNK_SIZE) + 1}...`;
      const chunkDoc = await PDFLib.PDFDocument.create();
      const pageIndices = [];
      for (let j = i; j < Math.min(i + CHUNK_SIZE, totalNewPages); j++) {
        pageIndices.push(j);
      }
      
      const copiedPages = await chunkDoc.copyPages(sourceDoc, pageIndices);
      copiedPages.forEach(p => chunkDoc.addPage(p));
      
      const chunkBytes = await chunkDoc.save({ useObjectStreams: true });
      chunkDataArray.push({ bytes: chunkBytes, pages: pageIndices.length });
    }

    // 2. Upload chunks sequentially with dynamic progress bar
    const uploadedChunksRecords = [];
    for (let i = 0; i < chunkDataArray.length; i++) {
      const currentProgress = Math.round(((i) / chunkDataArray.length) * 80) + 10;
      if (progressBar) progressBar.style.width = `${currentProgress}%`;
      statusDiv.textContent = `☁️ Streaming chunk ${i + 1} of ${chunkDataArray.length} to Google Drive...`;

      const base64Data = arrayBufferToBase64(chunkDataArray[i].bytes);
      const payload = JSON.stringify({
        fileName: `${subjectId}_chunk${i+1}_${Date.now()}.pdf`,
        mimeType: 'application/pdf',
        fileData: base64Data
      });

      // Use text/plain to bypass CORS Preflight restrictions
      const response = await fetch(GOOGLE_APPS_SCRIPT_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: payload
      });

      if (!response.ok) throw new Error(`Upload server connection failed (${response.status})`);
      const result = await response.json();
      if (result.status !== 'success') throw new Error(result.message || 'Drive upload failed.');

      // Format: "FILE_ID:PAGE_COUNT"
      uploadedChunksRecords.push(`${result.fileId}:${chunkDataArray[i].pages}`);
    }

    if (progressBar) progressBar.style.width = '95%';
    statusDiv.textContent = `🔄 Syncing document map to database...`;

    // 3. Dual Sync Database
    const subjectObj = globalSubjects.find(s => s.id === subjectId);
    let finalPathData = [];
    let finalTotalPages = totalNewPages;

    // If appending, simply add new chunks to the end of the existing chain! (Instant append)
    if (mode === 'append' && subjectObj && subjectObj.pdf_storage_path) {
      finalPathData = subjectObj.pdf_storage_path.split(',');
      finalTotalPages += (subjectObj.total_pages || 0);
    }
    
    finalPathData.push(...uploadedChunksRecords);
    const secureStorageString = finalPathData.join(','); // e.g. "idA:10,idB:10,idC:2"

    await supabaseClient.from('hierarchy_nodes').update({ 
      pdf_storage_path: secureStorageString, total_pages: finalTotalPages
    }).eq('id', subjectId);

    await supabaseClient.from('subjects').update({ 
      pdf_storage_path: secureStorageString, total_pages: finalTotalPages, last_updated: new Date() 
    }).eq('id', subjectId);

    if (progressBar) progressBar.style.width = '100%';
    statusDiv.style.color = 'var(--success)';
    statusDiv.textContent = `✅ Success! Document segmented and synced (${finalTotalPages} pages total).`;
    fileInput.value = '';

    await fetchStreamsAndSubjects();
    const uploaded = globalSubjects.find(s => s.id === subjectId);
    if (uploaded && needsSample(uploaded)) {
      try { await makeSample(uploaded); }
      catch (e) { statusDiv.textContent += ' The 5-page sample could not be made: use "Make missing samples".'; }
    }
  } catch (error) {
    console.error(error);
    statusDiv.style.color = 'var(--danger)';
    statusDiv.textContent = `❌ Error: ${error.message}`;
  } finally {
    setTimeout(() => { if (progressContainer) progressContainer.classList.add('hidden'); }, 4000);
  }
}

function arrayBufferToBase64(buffer) {
  let binary = '';
  const bytes = new Uint8Array(buffer);
  const len = bytes.byteLength;
  const chunkSize = 0x8000;
  for (let i = 0; i < len; i += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
  }
  return window.btoa(binary);
}

async function fetchStudents() {
  const { data: students, error } = await supabaseClient
    .from('students')
    .select('*')
    .order('full_name', { ascending: true });

  if (error) {
    console.error("Error fetching students:", error);
    return;
  }

  globalStudents = students || [];
  syncStudentSearchBox();
}

/* ---------- Student dropdown with a search bar pinned at the top ---------- */
let ssMatches = [];
let ssHighlight = 0;

const studentLabel = (stu) => `${stu.full_name} (@${stu.username})`;

// Keeps the closed box in step with the student list (after loading, creating or deleting a student)
function syncStudentSearchBox() {
  const hidden = document.getElementById('manage-student-select');
  const text = document.getElementById('ss-trigger-text');
  if (!hidden || !text) return;
  const open = activeStudentId ? globalStudents.find(s => s.id === activeStudentId) : null;
  hidden.value = open ? open.id : '';
  text.textContent = open ? studentLabel(open) : '-- Select a Student --';
  closeStudentDropdown();
}

function openStudentDropdown() {
  const panel = document.getElementById('ss-panel');
  const trigger = document.getElementById('ss-trigger');
  const search = document.getElementById('ss-search-input');
  if (!panel || !trigger || !search) return;
  panel.classList.remove('hidden');
  trigger.classList.add('is-open');
  trigger.setAttribute('aria-expanded', 'true');
  search.value = '';
  renderStudentOptions();
  search.focus();
}

function closeStudentDropdown() {
  document.getElementById('ss-panel')?.classList.add('hidden');
  const trigger = document.getElementById('ss-trigger');
  if (trigger) {
    trigger.classList.remove('is-open');
    trigger.setAttribute('aria-expanded', 'false');
  }
}

function toggleStudentDropdown() {
  const panel = document.getElementById('ss-panel');
  if (!panel) return;
  if (panel.classList.contains('hidden')) openStudentDropdown();
  else closeStudentDropdown();
}

function handleStudentTriggerKey(event) {
  if (event.key === 'Enter' || event.key === ' ' || event.key === 'ArrowDown') {
    event.preventDefault();
    const panel = document.getElementById('ss-panel');
    if (panel && panel.classList.contains('hidden')) openStudentDropdown();
  }
}

// Draws the list under the search bar (the search bar itself is never redrawn, so it keeps focus)
function renderStudentOptions() {
  const list = document.getElementById('ss-list');
  const search = document.getElementById('ss-search-input');
  if (!list || !search) return;

  const term = search.value.trim().toLowerCase();
  ssMatches = globalStudents.filter(stu => !term ||
    String(stu.full_name || '').toLowerCase().includes(term) ||
    String(stu.username || '').toLowerCase().includes(term));

  const current = ssMatches.findIndex(s => s.id === activeStudentId);
  ssHighlight = (!term && current >= 0) ? current : 0;

  list.innerHTML = '';
  if (!ssMatches.length) {
    const none = document.createElement('div');
    none.className = 'ss-empty';
    none.textContent = 'No student found.';
    list.appendChild(none);
    return;
  }

  ssMatches.forEach((stu, i) => {
    const row = document.createElement('div');
    row.className = 'ss-option' + (i === ssHighlight ? ' is-hl' : '') + (stu.id === activeStudentId ? ' is-current' : '');
    row.setAttribute('role', 'option');
    row.textContent = studentLabel(stu);
    row.addEventListener('mousemove', () => setStudentHighlight(i));
    row.addEventListener('click', () => pickStudent(stu.id));
    list.appendChild(row);
  });
  scrollStudentHighlightIntoView();
}

function setStudentHighlight(index) {
  if (index === ssHighlight) return;
  const rows = document.querySelectorAll('#ss-list .ss-option');
  rows[ssHighlight]?.classList.remove('is-hl');
  ssHighlight = index;
  rows[ssHighlight]?.classList.add('is-hl');
}

// Keeps the highlighted row visible without letting it slide under the pinned search bar
function scrollStudentHighlightIntoView() {
  const panel = document.getElementById('ss-panel');
  const head = panel && panel.querySelector('.ss-search');
  const row = document.querySelectorAll('#ss-list .ss-option')[ssHighlight];
  if (!panel || !head || !row) return;
  const top = row.offsetTop;
  if (top < panel.scrollTop + head.offsetHeight) panel.scrollTop = top - head.offsetHeight;
  else if (top + row.offsetHeight > panel.scrollTop + panel.clientHeight) panel.scrollTop = top + row.offsetHeight - panel.clientHeight;
}

function pickStudent(id) {
  const stu = globalStudents.find(s => s.id === id);
  if (!stu) return;
  document.getElementById('manage-student-select').value = id;
  document.getElementById('ss-trigger-text').textContent = studentLabel(stu);
  closeStudentDropdown();
  handleStudentSelectChange();
}

// Arrow keys move, Enter picks, Escape closes
function handleStudentSearchKey(event) {
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    if (!ssMatches.length) return;
    const step = event.key === 'ArrowDown' ? 1 : -1;
    setStudentHighlight((ssHighlight + step + ssMatches.length) % ssMatches.length);
    scrollStudentHighlightIntoView();
  } else if (event.key === 'Enter') {
    event.preventDefault();
    if (ssMatches[ssHighlight]) pickStudent(ssMatches[ssHighlight].id);
  } else if (event.key === 'Escape') {
    closeStudentDropdown();
    document.getElementById('ss-trigger')?.focus();
  } else if (event.key === 'Tab') {
    closeStudentDropdown();
  }
}

// Clicking anywhere outside the dropdown closes it
document.addEventListener('click', (e) => {
  if (e.target.closest && e.target.closest('#ss-wrap')) return;
  closeStudentDropdown();
});

async function handleStudentSelectChange() {
  const studentId = document.getElementById('manage-student-select').value;
  const container = document.getElementById('student-details-container');

  if (!studentId) {
    container.classList.add('hidden');
    activeStudentId = null;
    return;
  }

  activeStudentId = studentId;
  const student = globalStudents.find(s => s.id === studentId);
  document.getElementById('display-student-name').textContent = student ? student.full_name : '';
  
  container.classList.remove('hidden');
  await renderStudentEnrolledCourses(studentId);
}

async function renderStudentEnrolledCourses(studentId) {
  const listContainer = document.getElementById('student-enrolled-list');
  listContainer.innerHTML = '<p style="color:var(--text-muted);">Loading enrollments...</p>';

  const { data: enrollments, error } = await supabaseClient
    .from('student_courses')
    .select('id, subject_id, subjects(*)')
    .eq('student_id', studentId);

  if (error) {
    listContainer.innerHTML = `<p style="color:var(--danger);">Error: ${error.message}</p>`;
    return;
  }

  if (!enrollments || enrollments.length === 0) {
    listContainer.innerHTML = '<p style="color:var(--text-muted); padding:10px;">No enrolled subjects for this student.</p>';
    return;
  }

  listContainer.innerHTML = '';
  enrollments.forEach(item => {
    const sub = item.subjects;
    if (!sub) return;

    const div = document.createElement('div');
    div.className = 'picklist-item';
    div.innerHTML = `
      <div class="picklist-title">
        <b>${sub.subject_name}</b>
        <span class="picklist-tag">${sub.class_level} | ${sub.semester || 'N/A'} | NPR ${sub.price_npr || 0}</span>
      </div>
      <button type="button" class="btn-danger" style="padding:4px 10px; font-size:0.8rem; background: #dc3545; color: white; border: none; border-radius: 4px; cursor: pointer; width: auto;" onclick="removeSubjectFromStudent('${item.id}', '${sub.id}')">
        🗑️ Remove Course
      </button>
    `;
    listContainer.appendChild(div);
  });
}

async function removeSubjectFromStudent(enrollmentId, subjectId) {
  if (!confirm('Are you sure you want to remove this subject from the student?')) return;

  const { error } = await supabaseClient
    .from('student_courses')
    .delete()
    .eq('student_id', activeStudentId)
    .eq('subject_id', subjectId);

  if (error) {
    alert(`Error removing subject: ${error.message}`);
    console.error("Delete error:", error);
  } else {
    await renderStudentEnrolledCourses(activeStudentId);
    await loadAddableSubjects();
  }
}

async function deleteStudentAccount() {
  if (!activeStudentId) return;

  const student = globalStudents.find(s => s.id === activeStudentId);
  const studentName = student ? student.full_name : 'this student';

  if (!confirm(`🚨 Are you sure you want to permanently delete ${studentName}'s entire account? This action cannot be undone.`)) {
    return;
  }

  try {
    const { error: coursesErr } = await supabaseClient
      .from('student_courses')
      .delete()
      .eq('student_id', activeStudentId);

    if (coursesErr) throw coursesErr;

    const { error: studentErr } = await supabaseClient
      .from('students')
      .delete()
      .eq('id', activeStudentId);

    if (studentErr) throw studentErr;

    alert(`✅ ${studentName}'s account has been completely deleted.`);

    document.getElementById('student-details-container').classList.add('hidden');
    activeStudentId = null;
    await fetchStudents();

  } catch (err) {
    alert(`Error deleting student account: ${err.message}`);
    console.error("Account deletion error:", err);
  }
}

function handleManageClassChange() {
  const classVal = document.getElementById('add-sub-class').value;
  const streamSelect = document.getElementById('add-sub-stream');
  const semGroup = document.getElementById('add-sub-sem-group');

  streamSelect.innerHTML = '<option value="">-- Select Stream --</option>';
  streamSelect.disabled = !classVal;

  if (classVal === 'bachelor') {
    semGroup.classList.remove('hidden');
  } else {
    semGroup.classList.add('hidden');
    const semSelect = document.getElementById('add-sub-semester');
    if (semSelect) semSelect.value = '';
  }

  const picklist = document.getElementById('add-sub-picklist');
  picklist.innerHTML = '<p style="color:var(--text-muted); font-size:0.85rem; padding: 10px; text-align: center;">Select Level and Stream above to list subjects.</p>';

  if (!classVal) return;

  const filtered = globalStreams.filter(s => s.class_level === classVal);
  filtered.forEach(s => {
    const opt = document.createElement('option');
    opt.value = s.id;
    opt.textContent = s.stream_name;
    streamSelect.appendChild(opt);
  });
}

function handleManageStreamChange() {
  const classVal = document.getElementById('add-sub-class').value;
  if (classVal !== 'bachelor') {
    loadAddableSubjects();
  }
}

async function loadAddableSubjects() {
  const classVal = document.getElementById('add-sub-class').value;
  const streamId = document.getElementById('add-sub-stream').value;
  const semVal = document.getElementById('add-sub-semester').value;
  const picklist = document.getElementById('add-sub-picklist');

  picklist.innerHTML = '';

  if (!classVal || !streamId || (classVal === 'bachelor' && !semVal)) {
    picklist.innerHTML = '<p style="color:var(--text-muted); font-size:0.85rem; padding: 10px; text-align: center;">Complete level, stream, and semester selections above.</p>';
    return;
  }

  const { data: existingCourses } = await supabaseClient
    .from('student_courses')
    .select('subject_id')
    .eq('student_id', activeStudentId);

  const enrolledSubjectIds = new Set((existingCourses || []).map(c => c.subject_id));

  const filtered = globalSubjects.filter(sub => {
    const matchClass = sub.class_level === classVal;
    const matchStream = sub.stream_id === streamId;
    const matchSem = classVal === 'bachelor' ? sub.semester === semVal : true;
    return matchClass && matchStream && matchSem;
  });

  if (filtered.length === 0) {
    picklist.innerHTML = '<p style="color:var(--text-muted); font-size:0.85rem; padding: 10px; text-align: center;">No subjects found for this selection.</p>';
    return;
  }

  const streamObj = globalStreams.find(s => s.id === streamId);
  const streamName = streamObj ? streamObj.stream_name : '';

  filtered.forEach(subject => {
    const isEnrolled = enrolledSubjectIds.has(subject.id);
    const item = document.createElement('div');
    item.className = `picklist-item ${isEnrolled ? 'added' : ''}`;
    
    const tagInfo = classVal === 'bachelor' ? `${streamName} | ${semVal} Sem` : `${streamName}`;

    item.innerHTML = `
      <div class="picklist-title">
        <b>${subject.subject_name || subject.node_name}</b>
        <span class="picklist-tag">${tagInfo} | NPR ${subject.price_npr || 0}</span>
      </div>
      <button type="button" 
              class="btn-toggle-add ${isEnrolled ? 'added' : ''}" 
              ${isEnrolled ? 'disabled' : ''} 
              onclick="addSubjectToSelectedStudent('${subject.id}')">
        ${isEnrolled ? '✓ Enrolled' : '➕ Add'}
      </button>
    `;

    picklist.appendChild(item);
  });
}

async function addSubjectToSelectedStudent(subjectId) {
  if (!activeStudentId || !subjectId) {
    alert('Select a subject to add.');
    return;
  }

  const { data: existingCourses } = await supabaseClient
    .from('student_courses')
    .select('subject_id')
    .eq('student_id', activeStudentId);

  const existingSubjectIds = new Set((existingCourses || []).map(c => c.subject_id));

  if (existingSubjectIds.has(subjectId)) {
    alert('Student is already enrolled in this subject.');
    return;
  }

  const { error } = await supabaseClient
    .from('student_courses')
    .insert([{ student_id: activeStudentId, subject_id: subjectId }]);

  if (error) {
    alert(`Error adding subject: ${error.message}`);
  } else {
    await renderStudentEnrolledCourses(activeStudentId);
    await loadAddableSubjects();
  }
}

/* ==========================================
   ADMIN SIGN-IN
   A real login (Supabase Authentication). The DATABASE itself checks every
   request, so even someone who edits this page in their browser cannot read
   or change anything without being signed in as the teacher.
   ========================================== */

// Is there a valid teacher session right now?
async function isSignedInAsAdmin() {
  try {
    const { data: sessionData } = await supabaseClient.auth.getSession();
    if (!sessionData || !sessionData.session) return false;
    const { data, error } = await supabaseClient.rpc('is_admin');
    return !error && data === true;
  } catch (e) {
    return false;
  }
}

// Turn Supabase's sign-in error into a message that says what to check
function describeSignInError(error) {
  const text = (error && error.message ? error.message : '').toLowerCase();
  if (text.includes('invalid login credentials')) {
    return 'Wrong email or password. (If you are sure they are right, set a new password for this user in Supabase: Authentication, Users.)';
  }
  if (text.includes('not confirmed')) {
    return 'This account is not confirmed yet. In Supabase open Authentication, Users, open this user and confirm it (or create it again with Auto Confirm ticked).';
  }
  if (text.includes('disabled')) {
    return 'Email sign-in is switched off in Supabase. Open Authentication, Sign In / Providers, and make sure the Email provider is ENABLED (only "Allow new users to sign up" should be off).';
  }
  return 'Sign-in problem: ' + (error && error.message ? error.message : 'unknown error');
}

// Extra alarm (the real protection is the database): if the lock screen is removed
// without signing in, show a warning and send the visitor away
let adminUnlocked = false;
const lockScreenWatch = setInterval(() => {
  if (adminUnlocked) { clearInterval(lockScreenWatch); return; }
  if (!document.getElementById('admin-lock-overlay')) {
    clearInterval(lockScreenWatch);
    alert('Security violation: the lock screen was removed.');
    window.location.href = 'index.html';
  }
}, 500);

// Remove the lock screen and load the dashboard
function unlockAdminPage() {
  adminUnlocked = true;
  document.getElementById('admin-lock-overlay')?.remove();
  document.documentElement.style.overflow = '';
  document.body.style.overflow = '';
  initAdmin();
}

async function handleAdminLogin(event) {
  event.preventDefault();
  const email = document.getElementById('admin-user-input').value.trim();
  const password = document.getElementById('admin-pass-input').value;
  const errorDiv = document.getElementById('admin-lock-error');
  const submitBtn = event.target.querySelector('button[type="submit"]');

  errorDiv.style.display = 'none';
  if (submitBtn) submitBtn.disabled = true;

  try {
    const { error } = await supabaseClient.auth.signInWithPassword({ email, password });
    if (error) throw new Error(describeSignInError(error));

    if (!(await isSignedInAsAdmin())) {
      await supabaseClient.auth.signOut();
      throw new Error('This account is not allowed to manage the site.');
    }
    unlockAdminPage();
  } catch (err) {
    errorDiv.textContent = err.message || 'Sign-in failed. Please try again.';
    errorDiv.style.display = 'block';
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
}

async function adminSignOut() {
  await supabaseClient.auth.signOut();
  location.reload();
}

// The page stays locked (no scrolling, lock screen on top) until a valid teacher session is confirmed
document.documentElement.style.overflow = 'hidden';
document.body.style.overflow = 'hidden';
window.addEventListener('DOMContentLoaded', async () => {
  if (await isSignedInAsAdmin()) unlockAdminPage();
});

async function fetchAndRenderFeedback() {
  const container = document.getElementById('admin-feedback-list');
  if (!container) return;

  container.innerHTML = '<p style="color:var(--text-muted);">Loading feedback...</p>';

  const { data: feedbackList, error } = await supabaseClient
    .from('feedback')
    .select('*')
    .order('created_at', { ascending: false });

  if (error) {
    container.innerHTML = `<p style="color:var(--danger);">Error: ${error.message}</p>`;
    return;
  } 

  if (!feedbackList || feedbackList.length === 0) {
    container.innerHTML = '<p style="color:var(--text-muted);">No student feedback submitted yet.</p>';
    return;
  }

  container.innerHTML = '';
  feedbackList.forEach(item => {
    // Feedback is typed by anyone on the internet: put it on the page as plain TEXT only (never innerHTML)
    const make = (tag, text, style, className) => {
      const node = document.createElement(tag);
      if (text !== undefined) node.textContent = text;
      if (style) node.style.cssText = style;
      if (className) node.className = className;
      return node;
    };
    const rating = Math.min(5, Math.max(0, Math.round(Number(item.rating)) || 0));
    const div = make('div', undefined, '', 'picklist-item');
    const body = make('div', undefined, '', 'picklist-title');
    body.append(
      make('b', item.student_name),
      ' — ',
      make('span', '★'.repeat(rating) + '☆'.repeat(5 - rating), 'color: #ffc107;'),
      make('p', item.comment, 'margin: 4px 0 0 0; font-size: 0.9rem; color: var(--text-main); overflow-wrap: anywhere;'),
      make('span', new Date(item.created_at).toLocaleString(), '', 'picklist-tag')
    );
    div.appendChild(body);

    if (item.status) {   // exists once 13-feedback-samples.sql has been run
      body.appendChild(make('span', item.status === 'approved' ? 'On the home page' : item.status === 'rejected' ? 'Rejected' : 'Waiting for approval', '', 'picklist-tag'));
      const actions = make('div', undefined, 'display:flex; gap:6px; flex:none;');
      [['approved', 'Approve'], ['rejected', 'Reject']].forEach(([status, label]) => {
        const button = make('button', label, 'width:auto; height:32px; padding:0 10px; font-size:0.75rem;', status === 'rejected' ? 'btn-danger' : '');
        button.type = 'button';
        button.disabled = item.status === status;
        if (button.disabled) button.style.opacity = '0.4';
        button.addEventListener('click', async () => {
          button.disabled = true;
          const res = await supabaseClient.from('feedback').update({ status }).eq('id', item.id).select();
          if (res.error || !res.data || !res.data.length) alert('Could not save that. Please sign in again and retry.');
          fetchAndRenderFeedback();
        });
        actions.appendChild(button);
      });
      div.appendChild(actions);
    }
    container.appendChild(div);
  });
}
/* ==========================================
   EFFICIENT BINARY TO BASE64 CONVERTER
   ========================================== */
function arrayBufferToBase64(buffer) {
  let binary = '';
  const bytes = new Uint8Array(buffer);
  const len = bytes.byteLength;
  const chunkSize = 0x8000; // 32KB chunks prevent CPU freezing
  
  for (let i = 0; i < len; i += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
  }
  return window.btoa(binary);
}

/* ==========================================
   5-PAGE SAMPLES OF PAID BOOKS
   A separate small file, so visitors never receive the rest of the book.
   ========================================== */
const SAMPLE_PAGES = 5;

function needsSample(sub) {
  if (sub.preview_path === undefined) return false;   // 13-feedback-samples.sql not run yet
  const paid = !(sub.is_free === true || Number(sub.price_npr) === 0);
  const path = sub.pdf_storage_path || '';
  const current = sub.preview_path && (path + ',').startsWith(sub.preview_source + ',');
  return paid && path.includes(':') && Number(sub.total_pages) > SAMPLE_PAGES && !current;
}

async function fetchPiece(fileId) {
  try {
    const res = await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}?alt=media&key=${GOOGLE_DRIVE_API_KEY}`);
    if (res.ok) return await res.arrayBuffer();
  } catch (e) { /* use the backup route */ }
  const json = await (await fetch(`${GOOGLE_APPS_SCRIPT_URL}?fileId=${fileId}`)).json();
  if (json.status !== 'success') throw new Error('Could not read the book file.');
  return Uint8Array.from(atob(json.base64Data), c => c.charCodeAt(0)).buffer;
}

async function makeSample(sub) {
  const sample = await PDFLib.PDFDocument.create();
  const used = [];
  for (const piece of sub.pdf_storage_path.split(',')) {
    const doc = await PDFLib.PDFDocument.load(await fetchPiece(piece.split(':')[0]), { ignoreEncryption: true });
    const count = Math.min(doc.getPageCount(), SAMPLE_PAGES - sample.getPageCount());
    (await sample.copyPages(doc, [...Array(count).keys()])).forEach(p => sample.addPage(p));
    used.push(piece);
    if (sample.getPageCount() >= SAMPLE_PAGES) break;
  }
  const response = await fetch(GOOGLE_APPS_SCRIPT_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ fileName: `${sub.id}_sample_${Date.now()}.pdf`, mimeType: 'application/pdf', fileData: arrayBufferToBase64(await sample.save()) })
  });
  const result = await response.json();
  if (result.status !== 'success') throw new Error(result.message || 'Upload failed.');
  const { error } = await supabaseClient.from('subjects')
    .update({ preview_path: `${result.fileId}:${sample.getPageCount()}`, preview_source: used.join(',') })
    .eq('id', sub.id);
  if (error) throw error;
}

async function makeMissingSamples(button) {
  const status = document.getElementById('sample-status');
  button.disabled = true;
  await fetchStreamsAndSubjects();
  const todo = globalSubjects.filter(needsSample);
  const failed = [];
  for (let i = 0; i < todo.length; i++) {
    status.textContent = `Making sample ${i + 1} of ${todo.length}: ${todo[i].subject_name}. Keep this page open.`;
    try { await makeSample(todo[i]); }
    catch (e) { console.error(e); failed.push(todo[i].subject_name); }
  }
  await fetchStreamsAndSubjects();
  status.textContent = !todo.length ? 'Nothing to do: no paid book is missing a sample.'
    : `Done: ${todo.length - failed.length} made.` + (failed.length ? ` Failed: ${failed.join(', ')}` : '');
  button.disabled = false;
}
