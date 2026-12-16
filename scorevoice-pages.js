// ScoreVoice page-by-page transcription.
// One model call per music page instead of one call for the whole PDF,
// so large handwritten scores are transcribed rather than summarised.
// Loaded after the main script in index.html; uses its globals
// (fileB64, fileIsPDF, pdfPageCount, ld, eb, pl, cb, lt, lstep,
//  doStop, buildSynths, buildEvents, showPlayer, repairJSON).

var SV_WORKER = 'https://scorevoice.scorevoice.workers.dev';
var SV_MODEL = 'claude-sonnet-5-5';
var SV_VOICE_ORDER = ['Violin I', 'Violin II', 'Viola', 'Cello', 'Double Bass'];

function svPrompt(label) {
  return 'You are an expert orchestral music notation reader. Transcribe ONLY ' + label + ' of this string orchestra score, completely and literally.\n\n' +
    'Return ONLY a raw JSON object. No markdown, no backticks, no explanation.\n\n' +
    '{"isMusic":true,"title":"title or Unknown","tempo":50,"timeSignature":[4,4],"keySignature":"Bb major","voices":[{"name":"Violin I","instrument":"violin","measures":[{"notes":[{"pitches":["Bb4"],"duration":"4n"},{"pitch":"rest","duration":"4n"}]}]}]}\n\n' +
    'If this page contains no musical notation (cover, copyright, blank, or text only), return exactly {"isMusic":false}.\n\n' +
    'Rules:\n' +
    '- Staves top to bottom in every system: Violin I, Violin II, Viola, Cello, Double Bass. Include all five voices even if a staff only rests on this page.\n' +
    '- Read systems top to bottom, measures left to right. Include EVERY measure on the page, in order, for every voice. Count the barlines first, then fill that many measures per voice.\n' +
    '- Do NOT summarise, abbreviate, or skip repeated patterns. Write out every note of every ostinato and every repeat.\n' +
    '- pitch: scientific notation. C4=middle C. Sharps: F#4. Flats: Bb4 Eb3 Ab4.\n' +
    '- Double-stops and chords: one entry with all pitches, e.g. {"pitches":["Bb3","F4"],"duration":"2n"}. Divisi lines: include notes from BOTH lines.\n' +
    '- Tied notes: a separate entry for each notehead, including the tied-to note.\n' +
    '- Harmonics: give the sounding pitch as a single pitch.\n' +
    '- duration: 1n whole 2n half 4n quarter 8n eighth 16n sixteenth 32n. Dotted: d2n d4n d8n d16n. Triplets: 4t 8t 16t. Other tuplets: use the closest of these.\n' +
    '- rests: {"pitch":"rest","duration":"4n"}. A whole-bar rest is one entry: {"pitch":"rest","duration":"1n"}.\n' +
    '- Key signature: count the flats/sharps in the signature (two flats = Bb major). Tempo: use a printed metronome mark if present, otherwise estimate from the tempo word (Lento about 50).\n' +
    '- Completeness matters more than speed. A page like this typically contains 60 to 200 noteheads; if your answer has far fewer, you have missed notes.';
}

function svParseResponse(d) {
  var raw = (d.content || []).filter(function (b) { return b.type === 'text'; })
    .map(function (b) { return b.text; }).join('');
  if (!raw.trim()) {
    throw new Error('AI returned no notation (stop: ' + (d.stop_reason || 'unknown') + ')');
  }
  var js = raw.trim();
  var m1 = js.match(/```(?:json)?\s*([\s\S]+?)\s*```/); if (m1) js = m1[1];
  var m2 = js.match(/\{[\s\S]+/); if (m2) js = m2[0];
  js = repairJSON(js);
  return JSON.parse(js);
}

function svCountHeads(data) {
  var total = 0;
  (data.voices || []).forEach(function (v) {
    (v.measures || []).forEach(function (ms) {
      (ms.notes || []).forEach(function (n) {
        if (n.pitches) total += n.pitches.length;
        else if (n.pitch && n.pitch !== 'rest') total += 1;
      });
    });
  });
  return total;
}

async function svCallModel(content) {
  var res = await fetch(SV_WORKER, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: SV_MODEL,
      max_tokens: 32000,
      thinking: { type: 'between_tools' },
      messages: [{ role: 'user', content: content }]
    })
  });
  if (!res.ok) {
    var ej = await res.json().catch(function () { return {}; });
    throw new Error('API ' + res.status + ': ' + ((ej.error && ej.error.message) || res.statusText));
  }
  return svParseResponse(await res.json());
}

async function svTranscribeImage(b64, mime, label) {
  var lastErr = null;
  for (var attempt = 0; attempt < 2; attempt++) {
    try {
      var prompt = svPrompt(label) + (attempt
        ? '\n\nYour previous attempt was incomplete or unreadable. Transcribe again, measure by measure, and return complete valid JSON.'
        : '');
      var data = await svCallModel([
        { type: 'image', source: { type: 'base64', media_type: mime, data: b64 } },
        { type: 'text', text: prompt }
      ]);
      if (data.isMusic === false) return null;
      if (!data.voices || !data.voices.length || svCountHeads(data) === 0) {
        throw new Error('No musical voices found');
      }
      return data;
    } catch (err) {
      // API errors (credits, auth, bad request) will not fix themselves
      // on retry, and retrying doubles the cost. Fail fast.
      if (/^API 4/.test(err.message)) throw err;
      lastErr = err;
    }
  }
  throw lastErr;
}

// Render one PDF page to a JPEG and decide whether it is a music page.
// Music pages have many long horizontal staff lines; cover, copyright
// and blank pages do not.
async function svRenderPage(doc, pageNum) {
  var page = await doc.getPage(pageNum);
  var vp = page.getViewport({ scale: 2.2 });
  var canvas = document.createElement('canvas');
  canvas.width = Math.round(vp.width);
  canvas.height = Math.round(vp.height);
  var ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport: vp }).promise;

  var img = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  var staffRows = 0, dark = 0, sampled = 0;
  for (var y = 0; y < canvas.height; y++) {
    var rowDark = 0, rowSampled = 0;
    for (var x = 0; x < canvas.width; x += 3) {
      var i = (y * canvas.width + x) * 4;
      var lum = 0.299 * img[i] + 0.587 * img[i + 1] + 0.114 * img[i + 2];
      if (lum < 160) { rowDark++; dark++; }
      rowSampled++; sampled++;
    }
    if (rowSampled && rowDark / rowSampled > 0.25) staffRows++;
  }
  // Handwritten staff lines are broken and light, so a music page shows
  // dozens of rows that are at least a quarter dark; cover/text pages
  // show only a handful. Verified against a 16-page scanned score:
  // music pages scored 53-222, non-music pages 0-12.
  var textLen = 0;
  try {
    var tc = await page.getTextContent();
    textLen = tc.items.map(function (it) { return it.str || ''; }).join('').length;
  } catch (e) { /* scanned page with no text layer */ }
  // Cover/copyright/text pages carry a real text layer and weak staff
  // rows; scanned music pages have no text. Typeset music has strong
  // staff rows, so it passes despite its text.
  var isMusic = staffRows >= 12 && !(textLen > 40 && staffRows < 30);
  var b64 = canvas.toDataURL('image/jpeg', 0.88).split(',')[1];
  return { pageNum: pageNum, isMusic: isMusic, staffRows: staffRows, darkRatio: dark / sampled, b64: b64 };
}

function svCanonicalVoice(name) {
  var n = (name || '').toLowerCase();
  if (n.indexOf('violin ii') === 0 || n === 'violin 2' || n === 'vn ii') return 'Violin II';
  if (n.indexOf('violin i') === 0 || n === 'violin 1' || n === 'vn i') return 'Violin I';
  if (n.indexOf('viola') === 0) return 'Viola';
  if (n.indexOf('cello') === 0 || n.indexOf('violoncello') === 0) return 'Cello';
  if (n.indexOf('double bass') === 0 || n.indexOf('bass') === 0 || n.indexOf('contrabass') === 0) return 'Double Bass';
  return name;
}

function svInstrumentFor(name) {
  var map = {
    'Violin I': 'violin', 'Violin II': 'violin', 'Viola': 'viola',
    'Cello': 'cello', 'Double Bass': 'double bass'
  };
  return map[name] || 'violin';
}

// Merge per-page results (in page order) into one score. Voices are
// padded with whole-bar rests where a page omitted them, so every
// voice stays in step measure by measure.
function svMergePages(pageResults) {
  var merged = {
    title: 'Unknown', tempo: 100, timeSignature: [4, 4],
    keySignature: 'Unknown', totalMeasures: 0, voices: []
  };
  var byName = {};
  function voiceFor(name) {
    if (!byName[name]) {
      byName[name] = { name: name, instrument: svInstrumentFor(name), measures: [] };
      merged.voices.push(byName[name]);
    }
    return byName[name];
  }
  SV_VOICE_ORDER.forEach(voiceFor);

  pageResults.forEach(function (data) {
    if (!data) return;
    if (merged.title === 'Unknown' && data.title && data.title !== 'Unknown') merged.title = data.title;
    if (data.keySignature && merged.keySignature === 'Unknown') merged.keySignature = data.keySignature;
    if (data.tempo && merged.tempo === 100) merged.tempo = data.tempo;
    if (data.timeSignature && data.timeSignature.length === 2) merged.timeSignature = data.timeSignature;

    var pageMeasures = 0;
    (data.voices || []).forEach(function (v) {
      pageMeasures = Math.max(pageMeasures, (v.measures || []).length);
    });
    if (!pageMeasures) return;

    var seen = {};
    (data.voices || []).forEach(function (v) {
      var name = svCanonicalVoice(v.name);
      var target = voiceFor(name);
      seen[name] = true;
      for (var i = 0; i < pageMeasures; i++) {
        var ms = (v.measures || [])[i];
        target.measures.push(ms && ms.notes && ms.notes.length
          ? { notes: ms.notes }
          : { notes: [{ pitch: 'rest', duration: '1n' }] });
      }
    });
    merged.voices.forEach(function (v) {
      if (!seen[v.name]) {
        for (var i = 0; i < pageMeasures; i++) {
          v.measures.push({ notes: [{ pitch: 'rest', duration: '1n' }] });
        }
      }
    });
    merged.totalMeasures += pageMeasures;
  });

  merged.voices.sort(function (a, b) {
    var ia = SV_VOICE_ORDER.indexOf(a.name), ib = SV_VOICE_ORDER.indexOf(b.name);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });
  merged.voices.forEach(function (v) {
    v.measures.forEach(function (ms, i) { ms.number = i + 1; });
  });
  // Drop canonical voices that never sounded (single-stave scores).
  merged.voices = merged.voices.filter(function (v) {
    return svCountHeads({ voices: [v] }) > 0;
  });
  return merged;
}

async function convertPages() {
  if (!fileB64) return;
  ld.style.display = 'block'; eb.style.display = 'none'; pl.style.display = 'none';
  cb.disabled = true; doStop();
  var warnings = [];
  try {
    var merged;
    if (!fileIsPDF) {
      lt.textContent = 'Reading the score…';
      lstep.textContent = 'AI reading notation…';
      var single = await svTranscribeImage(fileB64, fileMime, 'this page');
      if (!single) throw new Error('No musical notation found in this image.');
      merged = svMergePages([single]);
    } else {
      var PDFJS = window._PDFJS;
      if (!PDFJS) throw new Error('PDF reader is still loading. Try again in a moment.');
      lt.textContent = 'Reading ' + pdfPageCount + ' pages…';
      lstep.textContent = 'Finding music pages…';
      var bin = atob(fileB64);
      var bytes = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      var doc = await PDFJS.getDocument({ data: bytes }).promise;

      var rendered = [];
      for (var p = 1; p <= doc.numPages; p++) {
        rendered.push(await svRenderPage(doc, p));
      }
      var musicPages = rendered.filter(function (r) { return r.isMusic; });
      if (!musicPages.length) {
        // Detection found nothing (unusual layout): fall back to every
        // non-blank page and let the model return isMusic:false.
        musicPages = rendered.filter(function (r) { return r.darkRatio > 0.002; });
      }
      if (!musicPages.length) throw new Error('No music pages found in this PDF.');
      var skipped = rendered.length - musicPages.length;

      var results = new Array(musicPages.length);
      var done = 0, next = 0, aborted = false;
      lstep.textContent = 'Transcribing page 1 of ' + musicPages.length + '…';
      async function worker() {
        while (!aborted && next < musicPages.length) {
          var idx = next++;
          var rp = musicPages[idx];
          try {
            results[idx] = await svTranscribeImage(
              rp.b64, 'image/jpeg',
              'page ' + rp.pageNum + ' of the PDF (music page ' + (idx + 1) + ' of ' + musicPages.length + ')'
            );
            if (!results[idx]) warnings.push('Page ' + rp.pageNum + ' had no notation.');
          } catch (err) {
            results[idx] = null;
            if (/credit balance/i.test(err.message)) aborted = true;
            warnings.push('Page ' + rp.pageNum + ' failed: ' + err.message);
          }
          done++;
          lstep.textContent = done < musicPages.length
            ? 'Transcribed ' + done + ' of ' + musicPages.length + ' music pages…'
            : 'Stitching pages together…';
        }
      }
      var pool = [];
      for (var w = 0; w < Math.min(3, musicPages.length); w++) pool.push(worker());
      await Promise.all(pool);

      if (skipped) warnings.push('Skipped ' + skipped + ' non-music page' + (skipped > 1 ? 's' : '') + '.');
      merged = svMergePages(results);
      if (!merged.voices.length || svCountHeads(merged) === 0) {
        throw new Error(warnings[0] || 'No musical voices found.');
      }
    }

    musicData = merged;
    lstep.textContent = 'Building synthesizer…';
    await buildSynths(musicData);
    buildEvents(musicData);
    ld.style.display = 'none'; cb.disabled = false;
    showPlayer(musicData);
    if (warnings.length) {
      eb.style.display = 'block';
      eb.textContent = warnings.join(' ');
    }
  } catch (err) {
    ld.style.display = 'none'; cb.disabled = false;
    eb.style.display = 'block'; eb.textContent = 'Error: ' + err.message;
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    svPrompt: svPrompt, svParseResponse: svParseResponse,
    svCountHeads: svCountHeads, svMergePages: svMergePages,
    svCanonicalVoice: svCanonicalVoice
  };
}

// Master volume control, injected next to the tempo slider.
// Controls Tone.Destination, so it works during playback and
// alongside per-voice mute/solo.
function svAddVolumeControl() {
  var pc = document.querySelector('.pc');
  if (!pc || document.getElementById('sv-vol')) return;
  var wrap = document.createElement('div');
  wrap.className = 'tctl';
  wrap.style.marginLeft = '0';
  var saved = 80;
  try {
    var s = parseInt(localStorage.getItem('sv-volume'), 10);
    if (!isNaN(s) && s >= 0 && s <= 100) saved = s;
  } catch (e) { /* storage unavailable */ }
  wrap.innerHTML =
    '<span class="tlbl">Volume</span>' +
    '<input type="range" id="sv-vol" min="0" max="100" step="1" value="' + saved + '">' +
    '<span class="tval" id="sv-vol-val">' + saved + '</span>';
  var tempoCtl = pc.querySelector('.tctl');
  if (tempoCtl) pc.insertBefore(wrap, tempoCtl); else pc.appendChild(wrap);
  function apply(v) {
    document.getElementById('sv-vol-val').textContent = v;
    if (typeof Tone !== 'undefined' && Tone.Destination) {
      Tone.Destination.mute = v === 0;
      if (v > 0) Tone.Destination.volume.value = 20 * Math.log10(v / 100);
    }
    try { localStorage.setItem('sv-volume', String(v)); } catch (e) { /* ignore */ }
  }
  document.getElementById('sv-vol').addEventListener('input', function () {
    apply(parseInt(this.value, 10));
  });
  apply(saved);
}
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', svAddVolumeControl);
} else {
  svAddVolumeControl();
}

// Show the extracted-note total beside the heading, e.g.
// "Extracted Notes (1,153)".
function svUpdateExtractedCount() {
  var ttl = document.querySelector('.np-ttl');
  if (!ttl) return;
  var n = (typeof baseEvents !== 'undefined' && baseEvents) ? baseEvents.length : 0;
  ttl.textContent = n
    ? 'Extracted Notes (' + n.toLocaleString('en-CA') + ')'
    : 'Extracted Notes';
}
(function () {
  var ng = document.getElementById('ng');
  if (ng && typeof MutationObserver !== 'undefined') {
    new MutationObserver(svUpdateExtractedCount)
      .observe(ng, { childList: true });
  }
  svUpdateExtractedCount();
})();

// Replace the chunky text glyphs on play/pause/stop with clean SVG icons.
(function () {
  var playSvg = '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">' +
    '<path d="M8 5.5v13l11-6.5z" fill="#1c1507"/></svg>';
  var pauseSvg = '<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">' +
    '<rect x="6" y="5" width="4" height="14" rx="1.2" fill="#1c1507"/>' +
    '<rect x="14" y="5" width="4" height="14" rx="1.2" fill="#1c1507"/></svg>';
  var stopSvg = '<svg width="11" height="11" viewBox="0 0 24 24" aria-hidden="true">' +
    '<rect x="5" y="5" width="14" height="14" rx="2.5" fill="currentColor"/></svg>';
  var stopb = document.getElementById('stopb');
  if (stopb) stopb.innerHTML = stopSvg;
  var playb = document.getElementById('playb');
  if (!playb) return;
  var busy = false;
  function polish() {
    if (busy) return;
    var t = playb.textContent || '';
    var isPause = t.indexOf('▮') !== -1 || t.indexOf('❚') !== -1;
    var want = isPause ? pauseSvg : playSvg;
    if (playb.innerHTML !== want) {
      busy = true;
      playb.innerHTML = want;
      busy = false;
    }
  }
  if (typeof MutationObserver !== 'undefined') {
    new MutationObserver(polish).observe(playb, { childList: true, characterData: true, subtree: true });
  }
  polish();
})();

// Highlight extracted notes as they play. Chips are rebuilt in
// chronological order (all notes, colour-coded by voice), then a
// lightweight timer lights up whichever notes are sounding.
(function () {
  var ng = document.getElementById('ng');
  if (!ng) return;
  var chips = [], events = [], rebuilding = false, lastActive = [];

  function rebuild() {
    if (rebuilding) return;
    if (typeof baseEvents === 'undefined' || !baseEvents.length) return;
    if (ng.dataset.svChrono === String(baseEvents.length) &&
        ng.children.length === baseEvents.length) return;
    rebuilding = true;
    events = baseEvents.slice().sort(function (a, b) {
      return a.beatT - b.beatT || String(a.vn).localeCompare(String(b.vn));
    });
    var voiceIdx = {};
    (typeof voiceNames !== 'undefined' ? voiceNames : []).forEach(function (n, i) {
      voiceIdx[n] = i;
    });
    ng.innerHTML = events.map(function (ev) {
      var col = (typeof vcColors !== 'undefined')
        ? vcColors[(voiceIdx[ev.vn] || 0) % vcColors.length] : '#c9a227';
      return '<span class="nc" title="' + ev.vn + '" style="border-left:3px solid ' +
        col + '">' + ev.pitch + '</span>';
    }).join('');
    ng.dataset.svChrono = String(baseEvents.length);
    chips = Array.prototype.slice.call(ng.children);
    lastActive = [];
    rebuilding = false;
    if (typeof svUpdateExtractedCount === 'function') svUpdateExtractedCount();
  }

  if (typeof MutationObserver !== 'undefined') {
    new MutationObserver(rebuild).observe(ng, { childList: true });
  }
  rebuild();

  setInterval(function () {
    if (!chips.length || typeof Tone === 'undefined') return;
    var playing = (typeof isPlaying !== 'undefined' && isPlaying) &&
      Tone.Transport.state === 'started';
    var beat = playing
      ? Tone.Transport.seconds / (60 / (typeof curTempo !== 'undefined' ? curTempo : 120))
      : -1;
    var active = [];
    if (beat >= 0) {
      for (var i = 0; i < events.length; i++) {
        var ev = events[i];
        if (ev.beatT > beat) break;
        if (beat < ev.beatT + Math.max(ev.beatD, 0.25)) active.push(i);
      }
    }
    if (active.join(',') === lastActive.join(',')) return;
    lastActive.forEach(function (i) { if (chips[i]) chips[i].classList.remove('active'); });
    active.forEach(function (i) { if (chips[i]) chips[i].classList.add('active'); });
    lastActive = active;
    if (active.length && chips[active[0]]) {
      chips[active[0]].scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }, 90);
})();
