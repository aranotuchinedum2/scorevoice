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
  return 'You are an expert orchestral music notation reader. Transcribe ONLY ' + label + ' of this score, completely and literally.\n\n' +
    'Return ONLY a raw JSON object. No markdown, no backticks, no explanation.\n\n' +
    '{"isMusic":true,"title":"title or Unknown","tempo":50,"timeSignature":[4,4],"keySignature":"Bb major","voices":[{"name":"Violin I","instrument":"violin","measures":[{"notes":[{"pitches":["Bb4"],"duration":"4n"},{"pitch":"rest","duration":"4n"}]}]}]}\n\n' +
    'If this page contains no musical notation (cover, copyright, blank, or text only), return exactly {"isMusic":false}.\n\n' +
    'Rules:\n' +
    '- Identify each staff by its printed label (left of the system), clef, and range. Name voices exactly: string orchestra = Violin I, Violin II, Viola, Cello, Double Bass (include all five even if a staff only rests); piano grand staff = Piano (Right Hand) and Piano (Left Hand); other staves by instrument: Flute, Oboe, Clarinet, Bassoon, Saxophone, Trumpet, Horn, Trombone, Tuba, Harp, Guitar, Organ, Soprano, Alto, Tenor, Bass (voices), Drums. A single unlabelled staff: name it Melody. Keep voices in staff order, top to bottom, and use the SAME names on every page.\n' +
    '- instrument field: lowercase instrument, e.g. violin, viola, cello, double bass, piano, flute, oboe, clarinet, bassoon, saxophone, trumpet, horn, trombone, tuba, harp, guitar, organ, voice, drums.\n' +
    '- Transposing instruments (clarinet, trumpet, horn, saxophone): give the SOUNDING pitch, not the written pitch.\n' +
    '- Drums/percussion staff: use these pitches for drum sounds: C2 kick drum, D2 snare, F#2 closed hi-hat, Bb2 open hi-hat, C#3 crash cymbal, D#3 ride cymbal, A2 low tom, B2 mid tom, D3 high tom, Eb3 tambourine.\n' +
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
    headers: { 'Content-Type': 'application/json', 'x-sv-access': (localStorage.getItem('sv-access') || '') },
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


function svDurationBeats(d) {
  var map = { '1n': 4, '2n': 2, '4n': 1, '8n': 0.5, '16n': 0.25, '32n': 0.125,
    'd2n': 3, 'd4n': 1.5, 'd8n': 0.75, 'd16n': 0.375,
    '4t': 2 / 3, '8t': 1 / 3, '16t': 1 / 6 };
  return map[d] || 1;
}

// Consistency check: voices should agree on measure count, and most
// measures should add up to the time signature. Returns problems found.
function svValidateSection(data) {
  var problems = [];
  if (!data || !data.voices || !data.voices.length) return ['empty'];
  var ts = data.timeSignature || [4, 4];
  var expected = ts[0] * (4 / ts[1]);
  var counts = data.voices.map(function (v) { return (v.measures || []).length; });
  var maxC = Math.max.apply(null, counts), minC = Math.min.apply(null, counts);
  if (maxC - minC > 0) problems.push('voices disagree on measures (' + minC + '-' + maxC + ')');
  var total = 0, incomplete = 0;
  data.voices.forEach(function (v) {
    (v.measures || []).forEach(function (ms, mi) {
      if (mi === 0 || mi === (v.measures.length - 1)) return; // pickup/final bars
      var beats = (ms.notes || []).reduce(function (a, n) { return a + svDurationBeats(n.duration); }, 0);
      total++;
      if (beats < expected * 0.75) incomplete++;
    });
  });
  if (total >= 4 && incomplete / total > 0.25) {
    problems.push(incomplete + ' of ' + total + ' measures incomplete');
  }
  return problems;
}

function svSectionScore(data) {
  if (!data) return -1;
  var measures = Math.max.apply(null, (data.voices || []).map(function (v) {
    return (v.measures || []).length;
  }).concat([0]));
  return svCountHeads(data) + measures * 10 - svValidateSection(data).length * 25;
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
      if (attempt === 0) await new Promise(function (r) { setTimeout(r, 3000); });
    }
  }
  throw lastErr;
}


// NOTE: contrast cleanup tested 2026-12-15 on the Lament and reduced
// extracted notes (1,153 -> 1,095), so it is not applied. Kept for reference.
// Gentle scan cleanup for handwritten/faint scores: grayscale plus a
// percentile contrast stretch. Deliberately mild so thin staff lines
// and pencil marks survive; no binarisation.
function svEnhanceCanvas(canvas) {
  var ctx = canvas.getContext('2d');
  var imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  var d = imageData.data;
  var hist = new Array(256).fill(0);
  var total = canvas.width * canvas.height;
  for (var i = 0; i < d.length; i += 4) {
    var lum = Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]);
    hist[lum]++;
  }
  function percentile(p) {
    var need = total * p, acc = 0;
    for (var v = 0; v < 256; v++) { acc += hist[v]; if (acc >= need) return v; }
    return 255;
  }
  var lo = percentile(0.01), hi = percentile(0.99);
  if (hi - lo < 40) { lo = Math.max(0, lo - 20); hi = Math.min(255, hi + 20); }
  var scale = 255 / Math.max(1, hi - lo);
  for (var j = 0; j < d.length; j += 4) {
    var g = 0.299 * d[j] + 0.587 * d[j + 1] + 0.114 * d[j + 2];
    var out = (g - lo) * scale;
    // Slight gamma lift for faint pencil without blowing out paper.
    out = 255 * Math.pow(Math.max(0, Math.min(255, out)) / 255, 0.92);
    d[j] = d[j + 1] = d[j + 2] = out;
  }
  ctx.putImageData(imageData, 0, 0);
  return canvas;
}

async function svEnhanceImageB64(b64, mime) {
  try {
    var img = new Image();
    await new Promise(function (resolve, reject) {
      img.onload = resolve; img.onerror = reject;
      img.src = 'data:' + mime + ';base64,' + b64;
    });
    var targetW = Math.min(2400, Math.max(img.naturalWidth, Math.min(1800, img.naturalWidth * 2)));
    var ratio = targetW / img.naturalWidth;
    var canvas = document.createElement('canvas');
    canvas.width = Math.round(img.naturalWidth * ratio);
    canvas.height = Math.round(img.naturalHeight * ratio);
    var ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return { b64: canvas.toDataURL('image/jpeg', 0.85).split(',')[1], mime: 'image/jpeg' };
  } catch (e) {
    return { b64: b64, mime: mime };
  }
}

// Render one PDF page to a JPEG and decide whether it is a music page.
// Music pages have many long horizontal staff lines; cover, copyright
// and blank pages do not.
async function svRenderPage(doc, pageNum) {
  var page = await doc.getPage(pageNum);
  var isMobile = /iPhone|iPad|Android/i.test(navigator.userAgent);
  var vp = page.getViewport({ scale: isMobile ? 2.6 : 3.0 });
  var canvas = document.createElement('canvas');
  canvas.width = Math.round(vp.width);
  canvas.height = Math.round(vp.height);
  var ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport: vp }).promise;

  var img = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  var staffRows = 0, dark = 0, sampled = 0;
  var rowRatio = new Array(canvas.height);
  for (var y = 0; y < canvas.height; y++) {
    var rowDark = 0, rowSampled = 0;
    for (var x = 0; x < canvas.width; x += 3) {
      var i = (y * canvas.width + x) * 4;
      var lum = 0.299 * img[i] + 0.587 * img[i + 1] + 0.114 * img[i + 2];
      if (lum < 160) { rowDark++; dark++; }
      rowSampled++; sampled++;
    }
    rowRatio[y] = rowSampled ? rowDark / rowSampled : 0;
    if (rowRatio[y] > 0.25) staffRows++;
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
  var b64 = canvas.toDataURL('image/jpeg', 0.92).split(',')[1];
  // Split dense pages at whitespace bands between systems so each
  // system is read zoomed-in. Up to 3 chunks, each at least 22% tall.
  var chunks = [{ b64: b64, barlines: 0 }];
  // Only dense pages split (handwritten orchestral scans measure ~0.074+
  // dark ratio; clean printed piano/synthetic ~0.06), so simple printed
  // scores stay one call per page.
  if (isMusic) { // Ungated splitting: verified 2026-12-16, ~1,194-1,208 notes/72-73 measures vs ~1,014/54 gated
    var H = canvas.height, bands = [], bandStart = -1;
    for (var yy = 0; yy < H; yy++) {
      if (rowRatio[yy] < 0.005 && bandStart < 0) bandStart = yy;
      if (rowRatio[yy] >= 0.005 && bandStart >= 0) {
        if (yy - bandStart > H * 0.015) bands.push(Math.round((bandStart + yy) / 2));
        bandStart = -1;
      }
    }
    var splits = [], last = 0;
    for (var bi = 0; bi < bands.length && splits.length < 2; bi++) {
      var by = bands[bi];
      if (by - last > H * 0.22 && H - by > H * 0.22) { splits.push(by); last = by; }
    }
    if (splits.length) {
      chunks = [];
      var bounds = [0].concat(splits).concat([H]);
      for (var ci = 0; ci < bounds.length - 1; ci++) {
        var pad = Math.round(H * 0.01);
        var y0 = Math.max(0, bounds[ci] - (ci ? pad : 0));
        var y1 = Math.min(H, bounds[ci + 1] + (ci < bounds.length - 2 ? pad : 0));
        var chunkDark = 0;
        for (var ry = y0; ry < y1; ry++) chunkDark += rowRatio[ry];
        if (chunkDark / Math.max(1, y1 - y0) < 0.01) continue; // blank tail section, skip wasted call
        var cc = document.createElement('canvas');
        cc.width = canvas.width; cc.height = y1 - y0;
        var cctx = cc.getContext('2d');
        cctx.fillStyle = '#ffffff'; cctx.fillRect(0, 0, cc.width, cc.height);
        cctx.drawImage(canvas, 0, y0, canvas.width, y1 - y0, 0, 0, cc.width, cc.height);
        // Count likely barlines: narrow columns dark over most of the
        // section height. Used as an expected-measures hint + check.
        var barlines = 0, inPeak = false, peakStart = 0;
        for (var cx = 0; cx < canvas.width; cx += 2) {
          var colDark = 0, colTotal = 0;
          for (var cy = y0; cy < y1; cy += 3) {
            var ii = (cy * canvas.width + cx) * 4;
            var ll = 0.299 * img[ii] + 0.587 * img[ii + 1] + 0.114 * img[ii + 2];
            if (ll < 160) colDark++;
            colTotal++;
          }
          var isPeak = colTotal && colDark / colTotal > 0.5;
          if (isPeak && !inPeak) { inPeak = true; peakStart = cx; }
          if (!isPeak && inPeak) {
            inPeak = false;
            if (cx - peakStart < canvas.width * 0.012 && peakStart > canvas.width * 0.08) barlines++;
          }
        }
        chunks.push({ b64: cc.toDataURL('image/jpeg', 0.92).split(',')[1], barlines: barlines });
      }
    }
  }
  return { pageNum: pageNum, isMusic: isMusic, staffRows: staffRows, darkRatio: dark / sampled, b64: b64, chunks: chunks };
}

function svCanonicalVoice(name) {
  var n = (name || '').toLowerCase().trim();
  if (n.indexOf('violin ii') === 0 || n === 'violin 2' || n === 'vn ii') return 'Violin II';
  if (n.indexOf('violin i') === 0 || n === 'violin 1' || n === 'vn i') return 'Violin I';
  if (n.indexOf('viola') === 0) return 'Viola';
  if (n.indexOf('cello') === 0 || n.indexOf('violoncello') === 0) return 'Cello';
  if (n.indexOf('double bass') === 0 || n.indexOf('contrabass') === 0) return 'Double Bass';
  if (n.indexOf('piano') === 0 && (n.indexOf('left') !== -1 || n.indexOf('lh') !== -1)) return 'Piano (Left Hand)';
  if (n.indexOf('piano') === 0) return 'Piano (Right Hand)';
  var known = ['Flute','Oboe','Clarinet','Bassoon','Saxophone','Trumpet','Horn',
    'Trombone','Tuba','Harp','Guitar','Organ','Soprano','Alto','Tenor','Bass',
    'Drums','Percussion','Melody','Voice','Choir'];
  for (var i = 0; i < known.length; i++) {
    if (n.indexOf(known[i].toLowerCase()) === 0) {
      return known[i] === 'Percussion' ? 'Drums' : known[i];
    }
  }
  return name;
}

function svInstrumentFor(name) {
  var map = {
    'Violin I': 'violin', 'Violin II': 'violin', 'Viola': 'viola',
    'Cello': 'cello', 'Double Bass': 'double bass',
    'Piano (Right Hand)': 'piano', 'Piano (Left Hand)': 'piano',
    'Flute': 'flute', 'Oboe': 'oboe', 'Clarinet': 'clarinet',
    'Bassoon': 'bassoon', 'Saxophone': 'saxophone', 'Trumpet': 'trumpet',
    'Horn': 'horn', 'Trombone': 'trombone', 'Tuba': 'tuba',
    'Harp': 'harp', 'Guitar': 'guitar', 'Organ': 'organ',
    'Soprano': 'voice', 'Alto': 'voice', 'Tenor': 'voice', 'Bass': 'voice',
    'Voice': 'voice', 'Choir': 'voice', 'Drums': 'drums', 'Melody': 'piano'
  };
  return map[name] || 'piano';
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
      var enhanced = await svEnhanceImageB64(fileB64, fileMime);
      var single = await svTranscribeImage(enhanced.b64, enhanced.mime, 'this page');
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

      var units = [];
      musicPages.forEach(function (rp) {
        (rp.chunks || [{ b64: rp.b64, barlines: 0 }]).forEach(function (chunk, ci) {
          units.push({ pageNum: rp.pageNum, chunk: ci + 1,
            of: (rp.chunks || [rp.b64]).length, b64: chunk.b64, barlines: chunk.barlines || 0 });
        });
      });
      var results = new Array(units.length);
      var svRetriesUsed = 0;
      var done = 0, next = 0, aborted = false;
      lstep.textContent = 'Transcribing ' + units.length + ' sections…';
      async function worker() {
        while (!aborted && next < units.length) {
          var idx = next++;
          var un = units[idx];
          try {
            results[idx] = await svTranscribeImage(
              un.b64, 'image/jpeg',
              'page ' + un.pageNum + ' of the PDF, section ' + un.chunk + ' of ' + un.of +
              ' (one system of the score; transcribe only the measures visible in this section' +
              (un.barlines >= 999 ? '; image processing counted about ' + un.barlines +
                ' barlines in this section, so expect roughly ' + un.barlines +
                ' measures per voice - if you find fewer, recount the barlines' : '') + ')'
            );
            if (!results[idx]) warnings.push('Page ' + un.pageNum + ' section ' + un.chunk + ' had no notation.');
            else {
              var problems = svValidateSection(results[idx]);
              if (un.barlines >= 3) {
                var gotMeasures = Math.max.apply(null, results[idx].voices.map(function (v) {
                  return (v.measures || []).length;
                }));
                if (gotMeasures < un.barlines - 1) {
                  problems.push('only ' + gotMeasures + ' measures but about ' + un.barlines + ' barlines counted');
                }
              }
              // Dense split sections get two reads; keep the fuller one.
              // Single-section (printed/simple) pages read once.
              if (false) { // Single read; double-read tested 2026-12-16, no gain for double cost
                lstep.textContent = 'Double-checking section ' + (idx + 1) + ' of ' + units.length + '…';
                try {
                  var retry = await svTranscribeImage(un.b64, 'image/jpeg',
                    'page ' + un.pageNum + ' section ' + un.chunk + ' of ' + un.of +
                    ' (second independent read; previous read may have been incomplete' + (problems.length ? ': ' + problems.join('; ') : '') +
                    '. Count barlines first, include every measure for every voice, and check each measure adds up to the time signature)');
                  if (retry && svSectionScore(retry) > svSectionScore(results[idx])) results[idx] = retry;
                } catch (e) { /* keep first read */ }
              }
            }
          } catch (err) {
            results[idx] = null;
            if (/credit balance/i.test(err.message)) aborted = true;
            warnings.push('Page ' + un.pageNum + ' section ' + un.chunk + ' failed: ' + err.message);
          }
          done++;
          lstep.textContent = done < units.length
            ? 'Transcribed ' + done + ' of ' + units.length + ' sections…'
            : 'Stitching sections together…';
        }
      }
      var pool = [];
      for (var w = 0; w < Math.min(3, units.length); w++) pool.push(worker());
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
    var t = (playb.textContent || '').trim();
    // Empty text means our SVG is already in place. Comparing innerHTML
    // here loops forever, because the browser reserialises the SVG
    // differently from the string we set.
    if (!t) return;
    var isPause = t.indexOf('▮') !== -1 || t.indexOf('❚') !== -1;
    busy = true;
    playb.innerHTML = isPause ? pauseSvg : playSvg;
    busy = false;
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
      // Scroll only inside the notes box, never the whole page.
      var ngBox = document.getElementById('ng');
      var chip = chips[active[0]];
      if (ngBox && chip) {
        var target = chip.offsetTop - ngBox.clientHeight / 2 + chip.offsetHeight / 2;
        if (Math.abs(ngBox.scrollTop - target) > 24) {
          ngBox.scrollTo({ top: Math.max(0, target), behavior: 'smooth' });
        }
      }
    }
  }, 90);
})();

// Instrument-aware synths: piano, winds, brass, plucked, organ, voices
// and a drum kit, alongside the original strings.
(function () {
  var RECIPES = {
    'violin':      { osc: 'sawtooth', cut: 4200, att: .07, dec: .1, sus: .85, rel: .95, vol: 0 },
    'viola':       { osc: 'sawtooth', cut: 2800, att: .1,  dec: .1, sus: .85, rel: 1.1, vol: -2 },
    'cello':       { osc: 'sawtooth', cut: 2000, att: .12, dec: .1, sus: .85, rel: 1.5, vol: -1 },
    'double bass': { osc: 'sawtooth', cut: 1400, att: .15, dec: .1, sus: .85, rel: 1.8, vol: -3 },
    'piano':       { osc: 'triangle', cut: 5200, att: .004, dec: .45, sus: .18, rel: 1.4, vol: 2 },
    'flute':       { osc: 'sine',     cut: 3600, att: .06, dec: .1, sus: .9,  rel: .35, vol: 1 },
    'oboe':        { osc: 'sawtooth', cut: 2400, att: .05, dec: .1, sus: .85, rel: .3,  vol: -2 },
    'clarinet':    { osc: 'square',   cut: 2200, att: .05, dec: .1, sus: .85, rel: .3,  vol: -3 },
    'bassoon':     { osc: 'sawtooth', cut: 1500, att: .07, dec: .1, sus: .85, rel: .4,  vol: -2 },
    'saxophone':   { osc: 'sawtooth', cut: 2600, att: .06, dec: .1, sus: .85, rel: .35, vol: -2 },
    'trumpet':     { osc: 'sawtooth', cut: 3800, att: .04, dec: .1, sus: .85, rel: .3,  vol: -3 },
    'horn':        { osc: 'sawtooth', cut: 1800, att: .09, dec: .1, sus: .85, rel: .5,  vol: -2 },
    'trombone':    { osc: 'sawtooth', cut: 2000, att: .07, dec: .1, sus: .85, rel: .4,  vol: -2 },
    'tuba':        { osc: 'sawtooth', cut: 1200, att: .09, dec: .1, sus: .85, rel: .5,  vol: -1 },
    'harp':        { osc: 'triangle', cut: 6000, att: .003, dec: .8, sus: .05, rel: 1.6, vol: 1 },
    'guitar':      { osc: 'triangle', cut: 3800, att: .003, dec: .35, sus: .08, rel: .8, vol: 1 },
    'organ':       { osc: 'square',   cut: 3000, att: .03, dec: .05, sus: .95, rel: .25, vol: -5 },
    'voice':       { osc: 'sine',     cut: 2400, att: .14, dec: .1, sus: .9,  rel: .6,  vol: 0 }
  };

  function makeDrums(destination) {
    var kick = new Tone.MembraneSynth({ pitchDecay: .04, octaves: 7,
      envelope: { attack: .001, decay: .38, sustain: .01, release: .4 } }).connect(destination);
    var tom = new Tone.MembraneSynth({ pitchDecay: .02, octaves: 4,
      envelope: { attack: .001, decay: .3, sustain: .01, release: .3 } }).connect(destination);
    var snareFilter = new Tone.Filter({ frequency: 1800, type: 'highpass' }).connect(destination);
    var snare = new Tone.NoiseSynth({ noise: { type: 'white' },
      envelope: { attack: .001, decay: .16, sustain: 0, release: .08 } }).connect(snareFilter);
    var hatFilter = new Tone.Filter({ frequency: 7500, type: 'highpass' }).connect(destination);
    var hat = new Tone.NoiseSynth({ noise: { type: 'white' },
      envelope: { attack: .001, decay: .05, sustain: 0, release: .03 } }).connect(hatFilter);
    var openHat = new Tone.NoiseSynth({ noise: { type: 'white' },
      envelope: { attack: .001, decay: .35, sustain: 0, release: .2 } }).connect(hatFilter);
    var crash = new Tone.MetalSynth({ envelope: { attack: .001, decay: 1.4, release: .8 },
      harmonicity: 5.1, modulationIndex: 32, resonance: 5200, octaves: 1.2 }).connect(destination);
    crash.volume.value = -14;
    var nodes = [kick, tom, snare, hat, openHat, crash, snareFilter, hatFilter];
    return {
      triggerAttackRelease: function (pitch, dur, time) {
        try {
          if (pitch === 'C2') kick.triggerAttackRelease('C1', '8n', time);
          else if (pitch === 'D2') snare.triggerAttackRelease('16n', time);
          else if (pitch === 'F#2') hat.triggerAttackRelease('32n', time);
          else if (pitch === 'Bb2' || pitch === 'A#2') openHat.triggerAttackRelease('8n', time);
          else if (pitch === 'C#3') crash.triggerAttackRelease('C6', '2n', time);
          else if (pitch === 'D#3' || pitch === 'Eb3') hat.triggerAttackRelease('16n', time);
          else tom.triggerAttackRelease(pitch, '8n', time);
        } catch (e) {}
      },
      releaseAll: function () {},
      dispose: function () { nodes.forEach(function (n) { try { n.dispose(); } catch (e) {} }); }
    };
  }

  buildSynths = async function (data) {
    Object.values(synths).forEach(function (s) { try { s.dispose(); } catch (e) {} });
    Object.values(volNodes).forEach(function (v) { try { v.dispose(); } catch (e) {} });
    synths = {}; volNodes = {}; svSynthCache = {};
    var rev = new Tone.Reverb({ decay: 3, wet: 0.28 });
    await rev.ready;
    var master = new Tone.Volume(-3).toDestination();
    rev.connect(master);
    data.voices.forEach(function (v) {
      var k = (v.instrument || svInstrumentFor(v.name) || 'piano').toLowerCase();
      var vol = new Tone.Volume(k === 'drums' ? -2 : (RECIPES[k] || RECIPES.piano).vol);
      vol.connect(rev);
      if (k === 'drums') {
        synths[v.name] = makeDrums(vol);
      } else {
        var r = RECIPES[k] || RECIPES.piano;
        var flt = new Tone.Filter({ frequency: r.cut, type: 'lowpass', rolloff: -24 });
        var sy = new Tone.PolySynth(Tone.Synth, {
          oscillator: { type: r.osc },
          envelope: { attack: r.att, decay: r.dec, sustain: r.sus, release: r.rel }
        });
        sy.chain(flt, vol);
        synths[v.name] = sy;
      }
      volNodes[v.name] = vol;
    });
  };

  // Swap one voice's instrument in place, reusing its volume node and
  // the existing reverb chain. Rebuilding every synth (and a fresh
  // reverb) mid-playback breaks the transport, so never do that here.
  var svSynthCache = {};
  window.svSwapInstrument = function (voice) {
    var k = (voice.instrument || 'piano').toLowerCase();
    var vol = volNodes[voice.name];
    if (!vol) {
      vol = new Tone.Volume(0).toDestination();
      volNodes[voice.name] = vol;
    }
    var old = synths[voice.name];
    var cacheKey = voice.name + '|' + k;
    var next = svSynthCache[cacheKey];
    if (!next) {
      if (k === 'drums') {
        next = makeDrums(vol);
      } else {
        var r = RECIPES[k] || RECIPES.piano;
        var flt = new Tone.Filter({ frequency: r.cut, type: 'lowpass', rolloff: -24 });
        next = new Tone.PolySynth(Tone.Synth, {
          oscillator: { type: r.osc },
          envelope: { attack: r.att, decay: r.dec, sustain: r.sus, release: r.rel }
        });
        next.chain(flt, vol);
      }
      svSynthCache[cacheKey] = next;
    }
    // Never dispose on swap: rapid switching used to create/dispose
    // synths faster than the audio graph could keep up, silencing
    // playback while the timer kept running. Cached synths stay
    // connected and silent until their instrument is chosen again.
    synths[voice.name] = next;
    if (old && old !== next) {
      try { old.releaseAll && old.releaseAll(); } catch (e) {}
    }
  };

  // MIDI export with a program per instrument; drums on channel 10.
  var PROGS = {
    'violin': 40, 'viola': 41, 'cello': 42, 'double bass': 43, 'piano': 0,
    'flute': 73, 'oboe': 68, 'clarinet': 71, 'bassoon': 70, 'saxophone': 65,
    'trumpet': 56, 'horn': 60, 'trombone': 57, 'tuba': 58, 'harp': 46,
    'guitar': 24, 'organ': 19, 'voice': 52, 'drums': 0
  };
  var origExport = exportMIDI;
  exportMIDI = function () {
    if (!musicData || !baseEvents.length) return origExport();
    var PPQ = 480, usPerBeat = Math.round(60000000 / curTempo);
    var byVoice = {}; voiceNames.forEach(function (vn) { byVoice[vn] = []; });
    baseEvents.forEach(function (ev) { if (byVoice[ev.vn]) byVoice[ev.vn].push(ev); });
    var all = [];
    all = all.concat([0x4D, 0x54, 0x68, 0x64]); all = all.concat(int32(6));
    all = all.concat(int16(1)); all = all.concat(int16(voiceNames.length + 1)); all = all.concat(int16(PPQ));
    var tt = [0x00, 0xFF, 0x51, 0x03, (usPerBeat >> 16) & 0xFF, (usPerBeat >> 8) & 0xFF, usPerBeat & 0xFF];
    var tn = musicData.title || 'ScoreVoice';
    tt = tt.concat([0x00, 0xFF, 0x03, tn.length]);
    for (var ci = 0; ci < tn.length; ci++) tt.push(tn.charCodeAt(ci) & 0xFF);
    tt = tt.concat([0x00, 0xFF, 0x2F, 0x00]);
    all = all.concat([0x4D, 0x54, 0x72, 0x6B]).concat(int32(tt.length)).concat(tt);
    var instByName = {};
    (musicData.voices || []).forEach(function (v) { instByName[v.name] = (v.instrument || '').toLowerCase(); });
    voiceNames.forEach(function (vn, vi) {
      var inst = instByName[vn] || svInstrumentFor(vn);
      var ch = inst === 'drums' ? 9 : (vi % 9) + (vi >= 9 ? 1 : 0);
      if (ch > 15) ch = 15;
      var prog = PROGS[inst] !== undefined ? PROGS[inst] : 0;
      var mev = [];
      (byVoice[vn] || []).forEach(function (ev) {
        var midi = noteNameToMidi(ev.pitch); if (midi === null) return;
        var st = Math.round(ev.beatT * PPQ), dur = Math.max(1, Math.round(ev.beatD * PPQ));
        mev.push({ tick: st, type: 'on', midi: midi });
        mev.push({ tick: st + dur, type: 'off', midi: midi });
      });
      mev.sort(function (a, b) { return a.tick - b.tick || (a.type === 'off' ? -1 : 1); });
      var tb = [0x00, 0xFF, 0x03, vn.length];
      for (var i = 0; i < vn.length; i++) tb.push(vn.charCodeAt(i) & 0xFF);
      tb = tb.concat([0x00, 0xC0 | ch, prog]);
      var cur = 0;
      mev.forEach(function (ev) {
        tb = tb.concat(writeVarLen(ev.tick - cur)); cur = ev.tick;
        tb = tb.concat(ev.type === 'on' ? [0x90 | ch, ev.midi, 80] : [0x80 | ch, ev.midi, 0]);
      });
      tb = tb.concat([0x00, 0xFF, 0x2F, 0x00]);
      all = all.concat([0x4D, 0x54, 0x72, 0x6B]).concat(int32(tb.length)).concat(tb);
    });
    var blob = new Blob([new Uint8Array(all)], { type: 'audio/midi' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = ((musicData.title || 'scorevoice').replace(/[^a-z0-9]/gi, '_').toLowerCase()) + '.mid';
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
  };
})();

// The voices heading no longer says "String" — scores can be anything now.
(function () {
  document.querySelectorAll('.sec-ttl').forEach(function (el) {
    if (el.textContent.trim() === 'String Voices') el.textContent = 'Voices';
  });
})();

// Per-voice instrument picker: change any voice's instrument after
// transcription, whatever the score originally said.
(function () {
  var OPTIONS = [
    ['violin', 'Violin'], ['viola', 'Viola'], ['cello', 'Cello'],
    ['double bass', 'Double Bass'], ['piano', 'Piano'], ['flute', 'Flute'],
    ['oboe', 'Oboe'], ['clarinet', 'Clarinet'], ['bassoon', 'Bassoon'],
    ['saxophone', 'Saxophone'], ['trumpet', 'Trumpet'], ['horn', 'Horn'],
    ['trombone', 'Trombone'], ['tuba', 'Tuba'], ['harp', 'Harp'],
    ['guitar', 'Guitar'], ['organ', 'Organ'], ['voice', 'Voice'],
    ['drums', 'Drums']
  ];
  var vl = document.getElementById('vl');
  if (!vl) return;

  function decorate() {
    if (typeof musicData === 'undefined' || !musicData || !musicData.voices) return;
    var rows = vl.querySelectorAll('.vi');
    rows.forEach(function (row, i) {
      if (row.querySelector('.sv-inst')) return;
      var voice = musicData.voices[i];
      if (!voice) return;
      var sel = document.createElement('select');
      sel.className = 'sv-inst';
      sel.title = 'Instrument for ' + voice.name;
      OPTIONS.forEach(function (o) {
        var opt = document.createElement('option');
        opt.value = o[0]; opt.textContent = o[1];
        sel.appendChild(opt);
      });
      sel.value = (voice.instrument || svInstrumentFor(voice.name) || 'piano').toLowerCase();
      sel.addEventListener('change', async function () {
        voice.instrument = sel.value;
        if (window.svSwapInstrument) window.svSwapInstrument(voice);
        else await buildSynths(musicData);
        var anyMuteSolo = voiceNames.some(function (n) {
          return muteState[n] || soloState[n];
        });
        if (anyMuteSolo && typeof applyMuteSolo === 'function') applyMuteSolo();
      });
      var btns = row.querySelector('.vbtns');
      if (btns) row.insertBefore(sel, btns); else row.appendChild(sel);
    });
  }

  if (typeof MutationObserver !== 'undefined') {
    new MutationObserver(decorate).observe(vl, { childList: true });
  }
  decorate();
})();

/* ---------- Free demo mode: samples + waitlist, private access code ---------- */
var SV_ACCESS_HASH='7826737cc4a39861ca13d49b06dcbd7935a40fa449169458249e7ade4548266a';
var svUnlocked=false;
function svN(p,d){return{pitch:p,duration:d};}
function svRest(d){return{pitch:'rest',duration:d};}
var SV_SAMPLES=[
 {label:'▶ Sample: Mary Had a Little Lamb (Piano)',score:{title:'Mary Had a Little Lamb',keySignature:'C major',timeSignature:[4,4],tempo:80,totalMeasures:8,pageCount:1,voices:[
  {name:'Piano (Right Hand)',instrument:'piano',measures:[
   {number:1,notes:[svN('E4','4n'),svN('D4','4n'),svN('C4','4n'),svN('D4','4n')]},
   {number:2,notes:[svN('E4','4n'),svN('E4','4n'),svN('E4','2n')]},
   {number:3,notes:[svN('D4','4n'),svN('D4','4n'),svN('D4','2n')]},
   {number:4,notes:[svN('E4','4n'),svN('G4','4n'),svN('G4','2n')]},
   {number:5,notes:[svN('E4','4n'),svN('D4','4n'),svN('C4','4n'),svN('D4','4n')]},
   {number:6,notes:[svN('E4','4n'),svN('E4','4n'),svN('E4','4n'),svN('E4','4n')]},
   {number:7,notes:[svN('D4','4n'),svN('D4','4n'),svN('E4','4n'),svN('D4','4n')]},
   {number:8,notes:[svN('C4','1n')]}]},
  {name:'Piano (Left Hand)',instrument:'piano',measures:[
   {number:1,notes:[svN('C3','2n'),svN('G2','2n')]},
   {number:2,notes:[svN('C3','2n'),svN('C3','2n')]},
   {number:3,notes:[svN('G2','2n'),svN('G2','2n')]},
   {number:4,notes:[svN('C3','2n'),svN('G2','2n')]},
   {number:5,notes:[svN('C3','2n'),svN('G2','2n')]},
   {number:6,notes:[svN('C3','2n'),svN('C3','2n')]},
   {number:7,notes:[svN('G2','2n'),svN('G2','2n')]},
   {number:8,notes:[svN('C3','1n')]}]}]}},
 {label:'▶ Sample: Canon in D (Strings)',score:{title:'Canon in D — Pachelbel (excerpt)',keySignature:'D major',timeSignature:[4,4],tempo:72,totalMeasures:4,pageCount:1,voices:[
  {name:'Violin I',instrument:'violin',measures:[
   {number:1,notes:[svN('F#5','2n'),svN('E5','2n')]},
   {number:2,notes:[svN('D5','2n'),svN('C#5','2n')]},
   {number:3,notes:[svN('B4','2n'),svN('A4','2n')]},
   {number:4,notes:[svN('B4','2n'),svN('C#5','2n')]}]},
  {name:'Violin II',instrument:'violin',measures:[
   {number:1,notes:[svN('D5','4n'),svN('C#5','4n'),svN('B4','4n'),svN('A4','4n')]},
   {number:2,notes:[svN('G4','4n'),svN('F#4','4n'),svN('G4','4n'),svN('E4','4n')]},
   {number:3,notes:[svN('D4','4n'),svN('F#4','4n'),svN('A4','4n'),svN('G4','4n')]},
   {number:4,notes:[svN('F#4','4n'),svN('D4','4n'),svN('F#4','4n'),svN('E4','4n')]}]},
  {name:'Viola',instrument:'viola',measures:[
   {number:1,notes:[svN('A4','2n'),svN('A3','2n')]},
   {number:2,notes:[svN('B3','2n'),svN('F#3','2n')]},
   {number:3,notes:[svN('G3','2n'),svN('D3','2n')]},
   {number:4,notes:[svN('G3','2n'),svN('A3','2n')]}]},
  {name:'Cello',instrument:'cello',measures:[
   {number:1,notes:[svN('D3','2n'),svN('A2','2n')]},
   {number:2,notes:[svN('B2','2n'),svN('F#2','2n')]},
   {number:3,notes:[svN('G2','2n'),svN('D2','2n')]},
   {number:4,notes:[svN('G2','2n'),svN('A2','2n')]}]},
  {name:'Double Bass',instrument:'double bass',measures:[
   {number:1,notes:[svN('D2','2n'),svN('A1','2n')]},
   {number:2,notes:[svN('B1','2n'),svN('F#1','2n')]},
   {number:3,notes:[svN('G1','2n'),svN('D2','2n')]},
   {number:4,notes:[svN('G1','2n'),svN('A1','2n')]}]}]}}
];
async function svLoadSample(i){
  var s=JSON.parse(JSON.stringify(SV_SAMPLES[i].score));
  musicData=s;
  eb.style.display='none';ld.style.display='none';
  await buildSynths(musicData);
  buildEvents(musicData);
  showPlayer(musicData);
  pl.scrollIntoView({behavior:'smooth',block:'start'});
}
async function svCheckAccess(){
  try{
    var q=new URLSearchParams(location.search).get('access');
    if(q)localStorage.setItem('sv-access',q);
    var code=localStorage.getItem('sv-access')||'';
    if(!code||!window.crypto||!crypto.subtle)return;
    var buf=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(code));
    var hex=Array.from(new Uint8Array(buf)).map(function(b){return b.toString(16).padStart(2,'0');}).join('');
    if(hex===SV_ACCESS_HASH){svUnlocked=true;var bn=document.getElementById('sv-demo-banner');if(bn)bn.remove();}
  }catch(e){}
}
(function svDemoInit(){
  var banner=document.createElement('div');banner.id='sv-demo-banner';banner.className='sv-demo-banner';
  banner.innerHTML='<strong>Free demo.</strong> Play the sample scores below — uploads open soon. '+
    '<button type="button" class="sv-waitlist-open">Join the waitlist</button>';
  var modal=document.createElement('div');modal.className='sv-modal';modal.style.display='none';
  modal.innerHTML='<div class="sv-modal-card"><button type="button" class="sv-modal-x" aria-label="Close">×</button>'+
    '<h3>Join the ScoreVoice waitlist</h3><p>Uploads open soon. Leave your email and be first in.</p>'+
    '<input type="email" class="sv-waitlist-email" placeholder="you@example.com" autocomplete="email">'+
    '<button type="button" class="sv-waitlist-join">Join waitlist</button>'+
    '<p class="sv-waitlist-msg"></p></div>';
  document.body.appendChild(modal);
  banner.querySelector('.sv-waitlist-open').onclick=function(){modal.style.display='flex';modal.querySelector('.sv-waitlist-email').focus();};
  modal.querySelector('.sv-modal-x').onclick=function(){modal.style.display='none';};
  modal.addEventListener('click',function(e){if(e.target===modal)modal.style.display='none';});
  modal.querySelector('.sv-waitlist-join').onclick=async function(){
    var email=modal.querySelector('.sv-waitlist-email').value.trim();
    var msg=modal.querySelector('.sv-waitlist-msg');
    if(!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)){msg.textContent='Please enter a valid email.';return;}
    msg.textContent='Joining…';
    try{
      var r=await fetch('https://mletivdznvcdqnzcihua.supabase.co/rest/v1/scorevoice_waitlist',{
        method:'POST',
        headers:{'Content-Type':'application/json','apikey':'sb_publishable_ug4rSBbhn9mX7vERmDUchA_kpEMODEw','Authorization':'Bearer sb_publishable_ug4rSBbhn9mX7vERmDUchA_kpEMODEw','Prefer':'return=minimal'},
        body:JSON.stringify({email:email})
      });
      if(r.ok||r.status===409){msg.textContent='You are on the list. Thank you!';}
      else{msg.textContent='Something went wrong. Please try again.';}
    }catch(e){msg.textContent='Something went wrong. Please try again.';}
  };
  cb.parentNode.insertBefore(banner,cb);
  var row=document.createElement('div');row.className='sv-sample-row';
  SV_SAMPLES.forEach(function(s,i){
    var b=document.createElement('button');b.type='button';b.className='sv-sample-btn';b.textContent=s.label;
    b.onclick=function(){svLoadSample(i);};
    row.appendChild(b);
  });
  cb.parentNode.insertBefore(row,cb.nextSibling);
  cb.addEventListener('click',function(e){
    if(svUnlocked)return;
    e.preventDefault();e.stopImmediatePropagation();
    eb.textContent='Uploads are opening soon. Play a free sample below, or join the waitlist from the banner above.';
    eb.style.display='block';
  },true);
  svCheckAccess();
})();


// PDF preview: small tappable box instead of inline rendered pages.
// Tapping opens the full PDF in a popup to scroll through.
(function () {
  function pdfSrc() {
    try { if (typeof fileB64 === 'string' && fileB64) return 'data:application/pdf;base64,' + fileB64; } catch (e) {}
    return '';
  }
  function enhance() {
    var pages = document.getElementById('pdf-pages');
    if (!pages || pages.dataset.svEnhanced) return;
    if (!pages.querySelector('canvas')) return;
    pages.dataset.svEnhanced = '1';
    var meta = document.getElementById('pm');
    var box = document.createElement('button');
    box.type = 'button';
    box.className = 'sv-pdf-preview';
    box.innerHTML = '<span class="sv-pdf-icon">PDF</span>' +
      '<span class="sv-pdf-label">Tap to view the full score</span>' +
      (meta && meta.textContent ? '<span class="sv-pdf-pages">' + meta.textContent + '</span>' : '');
    pages.parentNode.insertBefore(box, pages);
    pages.style.display = 'none';
    box.addEventListener('click', function () {
      var src = pdfSrc();
      if (!src) return;
      var modal = document.createElement('div');
      modal.className = 'sv-pdf-modal';
      modal.innerHTML = '<button type="button" class="sv-pdf-close" aria-label="Close">×</button>';
      var frame = document.createElement('div');
      frame.className = 'sv-pdf-frame sv-pdf-scroll';
      frame.textContent = 'Loading pages…';
      modal.appendChild(frame);
      // Render pages ourselves: iOS Safari's PDF viewer overflows the popup.
      (async function () {
        try {
          var pdfjs = window._PDFJS;
          var bin = atob(src.split(',')[1]);
          var bytes = new Uint8Array(bin.length);
          for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          var pdf = await pdfjs.getDocument({ data: bytes }).promise;
          frame.textContent = '';
          for (var n = 1; n <= pdf.numPages; n++) {
            var page = await pdf.getPage(n);
            var base = page.getViewport({ scale: 1 });
            var w = frame.clientWidth || 360;
            var scale = Math.min(2.5, (w * (window.devicePixelRatio || 1)) / base.width);
            var vp = page.getViewport({ scale: scale });
            var c = document.createElement('canvas');
            c.width = vp.width; c.height = vp.height;
            c.className = 'sv-pdf-page';
            frame.appendChild(c);
            await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
          }
        } catch (e) {
          frame.textContent = 'Could not render the PDF pages.';
        }
      })();
      document.body.appendChild(modal);
      document.body.style.overflow = 'hidden';
      function close() { modal.remove(); document.body.style.overflow = ''; }
      modal.querySelector('.sv-pdf-close').addEventListener('click', close);
      modal.addEventListener('click', function (e) { if (e.target === modal) close(); });
    });
  }
  var obs = new MutationObserver(enhance);
  function start() { enhance(); obs.observe(document.body, { childList: true, subtree: true }); }
  if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);
})();

// Download MP3: offline-render the transcription and encode it.
(function () {
  function loadLame() {
    return new Promise(function (res, rej) {
      if (window.lamejs) return res();
      var s = document.createElement('script');
      s.src = 'https://cdn.jsdelivr.net/npm/lamejs@1.2.1/lame.min.js';
      s.onload = res; s.onerror = rej;
      document.head.appendChild(s);
    });
  }
  async function downloadMP3(btn) {
    if (typeof musicData === 'undefined' || !musicData || !window.baseEvents && typeof baseEvents === 'undefined') return;
    var events = (typeof baseEvents !== 'undefined') ? baseEvents : [];
    if (!events.length) return;
    btn.disabled = true; var label = btn.textContent; btn.textContent = 'Rendering MP3…';
    try {
      await loadLame();
      var tempo = (typeof curTempo !== 'undefined' && curTempo) ? curTempo : 120;
      var secPerBeat = 60 / tempo;
      var endBeat = Math.max.apply(null, events.map(function (e) { return e.beatT + e.beatD; }));
      var duration = endBeat * secPerBeat + 3;
      var instByName = {};
      (musicData.voices || []).forEach(function (v) { instByName[v.name] = (v.instrument || 'piano').toLowerCase(); });
      // Sampled instruments (soundfont), like MIDI converters use,
      // instead of raw synth tones which sound thin.
      await new Promise(function (res, rej) {
        if (window.Soundfont) return res();
        var sc = document.createElement('script');
        sc.src = 'https://cdn.jsdelivr.net/npm/soundfont-player@0.12.0/dist/soundfont-player.min.js';
        sc.onload = res; sc.onerror = rej;
        document.head.appendChild(sc);
      });
      var GM = {
        'violin': 'violin', 'viola': 'viola', 'cello': 'cello',
        'double bass': 'contrabass', 'piano': 'acoustic_grand_piano',
        'flute': 'flute', 'oboe': 'oboe', 'clarinet': 'clarinet',
        'bassoon': 'bassoon', 'saxophone': 'alto_sax', 'trumpet': 'trumpet',
        'horn': 'french_horn', 'trombone': 'trombone', 'tuba': 'tuba',
        'harp': 'orchestral_harp', 'guitar': 'acoustic_guitar_nylon',
        'organ': 'church_organ', 'voice': 'choir_aahs', 'drums': 'percussive_organ'
      };
      var sr = 44100;
      var ctx = new OfflineAudioContext(2, Math.ceil(duration * sr), sr);
      var master = ctx.createGain(); master.gain.value = 0.9;
      var comp = ctx.createDynamicsCompressor();
      master.connect(comp); comp.connect(ctx.destination);
      // Simple generated hall reverb
      var conv = ctx.createConvolver();
      var irLen = sr * 2.2, ir = ctx.createBuffer(2, irLen, sr);
      for (var ch = 0; ch < 2; ch++) {
        var d = ir.getChannelData(ch);
        for (var i = 0; i < irLen; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / irLen, 2.6);
      }
      conv.buffer = ir;
      var wet = ctx.createGain(); wet.gain.value = 0.22;
      conv.connect(wet); wet.connect(master);
      var players = {};
      var names = Object.keys(instByName);
      for (var ni = 0; ni < names.length; ni++) {
        var nm = names[ni];
        var gm = GM[instByName[nm]] || 'acoustic_grand_piano';
        try {
          players[nm] = await Soundfont.instrument(ctx, gm, {
            soundfont: 'MusyngKite', destination: master
          });
          players[nm].connect(conv);
        } catch (e) { players[nm] = null; }
      }
      events.forEach(function (ev) {
        var pl = players[ev.vn]; if (!pl) return;
        try {
          pl.play(ev.pitch, ev.beatT * secPerBeat, {
            duration: Math.max(0.15, ev.beatD * secPerBeat), gain: 1.25
          });
        } catch (e) {}
      });
      var buffer = await ctx.startRendering();
      var left = buffer.getChannelData(0);
      var right = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : left;
      var enc = new lamejs.Mp3Encoder(2, buffer.sampleRate, 192);
      var parts = [];
      var BLOCK = 1152;
      function to16(arr, start, len) {
        var out = new Int16Array(len);
        for (var i = 0; i < len; i++) {
          var v = Math.max(-1, Math.min(1, arr[start + i] || 0));
          out[i] = v < 0 ? v * 32768 : v * 32767;
        }
        return out;
      }
      for (var i = 0; i < left.length; i += BLOCK) {
        var len = Math.min(BLOCK, left.length - i);
        var data = enc.encodeBuffer(to16(left, i, len), to16(right, i, len));
        if (data.length) parts.push(new Uint8Array(data));
      }
      var tail = enc.flush();
      if (tail.length) parts.push(new Uint8Array(tail));
      var blob = new Blob(parts, { type: 'audio/mpeg' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = ((musicData.title || 'scorevoice').replace(/[^a-z0-9]/gi, '_').toLowerCase()) + '.mp3';
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
    } catch (e) {
      alert('MP3 render failed: ' + e.message);
    }
    btn.disabled = false; btn.textContent = label;
  }
  function addButton() {
    document.querySelectorAll('button').forEach(function (b) {
      if (!/export midi/i.test(b.textContent) || b.dataset.svMp3) return;
      b.dataset.svMp3 = '1';
      var mp3 = document.createElement('button');
      mp3.type = 'button';
      mp3.textContent = 'Download MP3';
      mp3.className = b.className;
      mp3.style.marginLeft = '8px';
      mp3.addEventListener('click', function () { downloadMP3(mp3); });
      b.parentNode.insertBefore(mp3, b.nextSibling);
    });
  }
  var obs = new MutationObserver(addButton);
  function start() { addButton(); obs.observe(document.body, { childList: true, subtree: true }); }
  if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);
})();
