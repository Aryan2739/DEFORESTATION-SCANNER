// Browser-only scan settings. No image buffers, place queries or user notes in links.
(() => {
  const fields = ["y1","y2","m1","m2","res","max-cloud","forest-thresh","min-drop","biomass"];
  const key = "ds:library:v1";
  const presets = Object.keys(appConfig.preset_defaults);
  const boxName = bbox => presets.find(n => String(appConfig.regions[n]) === String(bbox)) || "Select on Map / Custom AOI";
  const name = bbox => appConfig.regions[boxName(bbox)] ? boxName(bbox) :
    ((bbox[1]+bbox[3])/2).toFixed(3) + "°, " + ((bbox[0]+bbox[2])/2).toFixed(3) + "°";
  const numberKey = id => id.replace("-", "_");
  function settings(run) {
    const values = fields.map(id => run ? run[numberKey(id)] : Number(el(id).value));
    return [...(run ? run.bbox : currentBbox), ...values,
      +(run ? run.timeline : el("timeline").checked), +(run ? run.check_acc : el("check-acc").checked)];
  }
  function valid(a) {
    if (!Array.isArray(a) || a.length !== 15 || !a.every(Number.isFinite)) return false;
    const [,,,,y1,y2,m1,m2,res,cloud,forest,drop,bio,tl,ref] = a;
    return [y1,y2,m1,m2,res,cloud,bio,tl,ref].every(Number.isInteger) &&
      [10,20,40].includes(res) && [0,1].includes(tl) && [0,1].includes(ref) &&
      cloud>=5 && cloud<=60 && forest>=.35 && forest<=.7 && drop>=.15 && drop<=.5 &&
      bio>=100 && bio<=400 && y1>=2017 && y2<=appConfig.current_year &&
      m1>=1 && m2<=12 && !GeoUtils.validateRunParams(a.slice(0,4),y1,y2,m1,m2,res,!!tl).length;
  }
  function restore(a) {
    if (!valid(a) || el("run-btn").disabled) {
      el("tool-note").textContent = "Check the shared settings or wait for the current scan to finish.";
      return;
    }
    clearResultMapOverlays();
    currentBbox = a.slice(0,4);
    el("region-preset").value = boxName(currentBbox);
    el("place-search").value = el("place-search-msg").textContent = "";
    fields.forEach((id,i) => {
      el(id).value = a[i+4];
      el(id).dispatchEvent(new Event("input"));
    });
    el("m2").dispatchEvent(new Event("change"));
    el("timeline").checked = !!a[13];
    el("check-acc").checked = !!a[14];
    syncInputsFromBbox();
    el("status-box").classList.add("hidden");
    el("tool-note").textContent = "Settings loaded. Run analysis to get a fresh report.";
    el("workspace").scrollIntoView();
  }
  async function share(run, note) {
    const a = settings(run);
    if (!valid(a)) { note.textContent = "Check your area, dates and resolution first."; return; }
    const url = location.origin + location.pathname + "#workspace?scan=" + a.join(",");
    try {
      if (navigator.share && matchMedia("(pointer: coarse)").matches) {
        await navigator.share({ title:"Forest scan settings", url });
        note.textContent = "Scan settings shared.";
      } else {
        await navigator.clipboard.writeText(url);
        note.textContent = "Link copied. Includes coordinates and settings. Open it to rerun the scan.";
      }
    } catch (err) {
      if (err.name !== "AbortError") note.textContent = "Copy this link with coordinates and settings " + url;
    }
  }
  if (navigator.share && matchMedia("(pointer: coarse)").matches) el("share-area").textContent="Share area";
  el("share-area").onclick = () => share(null,el("tool-note"));
  el("share-report").onclick = () => share(reportArea,el("report-note"));
  el("pdf-quick").onclick = () => el("dl-print").click();
  el("inspect").onclick = () => {
    document.querySelector('[data-tab="split"]').click();
    el("tabs-bar").scrollIntoView({block:"center"});
  };
  function read() {
    try {
      const db = JSON.parse(localStorage.getItem(key));
      if (db && Array.isArray(db.rows)) return db;
    } catch {}
    return { remember:false, rows:[] };
  }
  function write(db) {
    try { localStorage.setItem(key, JSON.stringify(db)); return true; }
    catch { el("tool-note").textContent = "Browser storage unavailable. Share the settings to keep a copy."; return false; }
  }
  function remember() {
    const on = read().remember;
    el("remember").setAttribute("aria-pressed",String(on));
    el("remember").textContent = on ? "History on" : "History off";
  }
  el("remember").onclick = () => {
    const db = read();
    db.remember = !db.remember;
    write(db);
    remember();
  };
  remember();
  el("save-area").onclick = () => {
    const db = read(), a = settings();
    if (!valid(a)) { el("tool-note").textContent = "Check your area, dates and resolution first."; return; }
    if (db.rows.some(row => row.saved && String(row.a) === String(a))) {
      el("tool-note").textContent = "Already saved in My scans."; return;
    }
    db.rows.unshift({a,saved:true});
    if (write(db)) el("tool-note").textContent = "Area and settings saved in My scans.";
  };
  function element(tag,label) {
    const node = document.createElement(tag);
    node.textContent = label;
    return node;
  }
  function list() {
    const db = read(), selected = new Set();
    const root = el("records");
    root.replaceChildren();
    el("comparison").textContent = "";
    if (!db.rows.length) root.textContent = "Save a place or turn history on to keep your last 12 scan summaries.";
    db.rows.forEach((row,i) => {
      const a = row.a;
      const item = element("article","");
      const title = element("strong", name(a.slice(0,4)));
      item.append(title,element("p",a[4]+"–"+a[5]+" · "+a[8]+" m · "+(row.saved ? "Saved place" : row.loss+" ha flagged · "+row.date)));
      if (!row.saved) {
        const label = element("label","Compare ");
        const check = document.createElement("input");
        check.type = "checkbox";
        check.onchange = () => {
          if (check.checked && selected.size===2) { check.checked=false; return; }
          check.checked ? selected.add(row) : selected.delete(row);
          const [x,y] = selected;
          el("comparison").textContent = y ? [x,y].map(r => name(r.a.slice(0,4))+" ("+r.a[4]+"–"+r.a[5]+") · "+r.loss+" ha / "+r.pct+"% of starting canopy").join("\n") +
            "\nAreas and settings may differ. Compare percentages alongside the images." : "";
        };
        label.append(check);
        item.append(label);
      }
      const open = element("button","Reopen"), remove = element("button","Remove");
      open.onclick = () => { el("library").close(); restore(a); };
      remove.onclick = () => { db.rows.splice(i,1); if (write(db)) list(); };
      item.append(open);
      const latest = new Date().getFullYear()-1;
      if (latest>a[5]) {
        const update = element("button","Check through "+latest);
        update.onclick=()=>{
          const newer = [...a];
          newer[5] = latest;
          el("library").close();
          restore(newer);
        };
        item.append(update);
      }
      item.append(remove);
      root.append(item);
    });
  }
  el("history").onclick = () => { list(); el("library").showModal(); };
  window.addEventListener("ds:report", () => {
    const db = read(), a = settings(reportArea), f = lastResult.facts;
    const prev = db.rows.find(r => !r.saved && r.a[5]<a[5] && a.every((n,i)=>i===5 || n===r.a[i]));
    el("report-note").textContent = "";
    if (prev) {
      const diff = f.canopy_loss_detected_ha-prev.loss;
      el("report-note").textContent = "Compared with your scan ending in "+prev.a[5]+", this scan flags "+Math.abs(diff).toFixed(1)+" ha "+(diff<0?"less":"more")+". Check both images before drawing conclusions.";
    }
    if (!db.remember || !valid(a)) return;
    db.rows.unshift({a,loss:f.canopy_loss_detected_ha,pct:f.percent_canopy_loss_detected,date:new Date().toLocaleDateString()});
    let count = 0;
    db.rows = db.rows.filter(r=>r.saved || ++count<=12);
    write(db);
  });
  function loadLink() {
    if (!location.hash.startsWith("#workspace?scan=")) return;
    restore(location.hash.split("=")[1].split(",").map(Number));
    history.replaceState(null,"","#workspace");
  }
  window.addEventListener("hashchange",loadLink);
  loadLink();
  el("choose-area").addEventListener("click", event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    el("place-search").focus({preventScroll:true});
  });
  const places = [
    ["Rondônia", "Brazil",1], ["East Kalimantan","Indonesia",2], ["Tadoba buffer","India",3], ["Congo Basin","DR Congo",4]
  ];
  places.forEach(([place,country,i]) => {
    const [w,s,e,n] = appConfig.regions[presets[i]];
    const lon=(w+e)/2, lat=(s+n)*Math.PI/360;
    const x=Math.floor((lon+180)/360*1024), y=Math.floor((1-Math.asinh(Math.tan(lat))/Math.PI)*512);
    const card = element("a","");
    card.href="#workspace";
    const img = new Image();
    img.alt="";
    img.loading="lazy";
    img.src="https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/10/"+y+"/"+x;
    img.onerror=()=>img.remove();
    card.append(img,element("small",country),element("strong",place+" ↗"));
    card.onclick = () => {
      el("region-preset").value=presets[i];
      el("region-preset").dispatchEvent(new Event("change"));
    };
    el("sites").append(card);
  });
  let hindi=false;
  const copy=[
    ['label[for="place-search"]',"जगह खोजें"],["#search-btn","खोजें"],['label[for="y1"]',"पहला साल"],
    ['label[for="y2"]',"अंतिम साल"],[".studio-head h2","वन स्कैनर"],["#save-area","＋ जगह सहेजें"],
    ["#history","मेरे स्कैन"],["#share-area","लिंक साझा करें"],["#advanced-settings summary span","विशेष सेटिंग"],
    [".legend-hint","क्षेत्र चुनने के लिए नक्शे पर टैप करें या आयत बनाएँ"],["#inspect","तस्वीरें मिलाएँ ↗"],
    ["#share-report","सेटिंग साझा करें"],["#pdf-quick","PDF सहेजें ↓"]
  ].map(([selector,hi])=>{ const node=document.querySelector(selector); return [node,node.textContent,hi]; });
  function language() {
    for (const [node,en,hi] of copy) {
      node.textContent=hindi ? hi : en;
      node.lang=hindi?"hi":"en";
    }
    el("language").textContent=hindi?"English":"हिन्दी";
    el("language").lang=hindi?"en":"hi";
    el("place-search").placeholder=hindi?"जगह का नाम या अक्षांश, देशांतर":"Place name or lat, lon";
    el("timeline").parentElement.lastChild.textContent=hindi?" हर साल दिखाएँ":" Show each year";
    el("check-acc").parentElement.lastChild.textContent=hindi?" Hansen से मिलाएँ":" Cross-check with Hansen";
    if (hindi) {
      el("run-btn").textContent=el("run-btn").disabled?"स्कैन जारी है…":"स्कैन करें";
      el("cancel-btn").textContent="रोकें";
    } else if (!el("run-btn").disabled) el("run-btn").textContent="Run analysis";
    if(lastResult) {
      renderKeyFindings(lastResult);
      if (hindi) {
        const f=lastResult.facts;
        el("key-findings-text").textContent=lastResult.years.join("–")+" के बीच "+f.canopy_loss_detected_ha+" हेक्टेयर क्षेत्र में पेड़ों की छतरी कम होने के संकेत मिले। यह शुरुआती हरित आवरण का "+f.percent_canopy_loss_detected+"% है। कारण जानने के लिए दोनों तस्वीरें और स्थानीय जानकारी जाँचें।";
      }
    }
  }
  el("language").onclick=()=>{hindi=!hindi;language();};
  let meterTimer = null;
  let started = 0, updated = 0, percent = 0, finish = 0;
  function showTime() {
    const now = performance.now();
    const seconds = Math.ceil((finish - now) / 1000);
    let text = hindi ? "समय का अनुमान…" : "Estimating time…";
    if (finish && (seconds <= 0 || now - updated > 15000)) {
      text = hindi ? "अनुमान बदल रहा है…" : "Updating estimate…";
    } else if (finish) {
      const duration = seconds >= 60 ? Math.ceil(seconds / 60) + (hindi ? " मिनट" : " min")
        : seconds + (hindi ? " सेकंड" : "s");
      text = hindi ? "लगभग " + duration + " शेष" : "About " + duration + " left";
    }
    el("scan-eta").textContent = text;
  }
  window.stopScanMeter = () => {
    clearInterval(meterTimer);
    meterTimer = null;
    el("scan-meter").classList.add("hidden");
    el("scan-estimate").hidden = true;
    el("scan-loss").textContent = el("scan-pending").textContent = "";
  };
  window.updateScanMeter = msg => {
    if (meterTimer === null) return;
    if (msg.type === "preliminary") {
      const area = msg.lossHa.toLocaleString(hindi ? "hi-IN" : "en", { maximumFractionDigits: 1 });
      el("scan-loss").textContent = hindi ? area + " हेक्टेयर संभावित नुकसान" : area + " ha possible canopy loss";
      el("scan-pending").textContent = msg.years.join("–") + " · " + msg.percentLoss +
        (hindi ? "% · प्रारंभिक अनुमान। Hansen जाँच जारी है।" : "% · Preliminary estimate. Hansen check pending.");
      el("scan-estimate").hidden = false;
      el("scan-estimate").scrollIntoView({block:"nearest"});
      return;
    }
    percent = msg.percent;
    updated = performance.now();
    el("scan-bar").value = percent;
    el("scan-percent").textContent = percent + "%";
    if (percent >= 10 && updated - started >= 1000) {
      finish = updated + (updated - started) * (100 - percent) / percent;
    }
    showTime();
  };
  window.addEventListener("ds:scan-state",({detail})=>{
    window.stopScanMeter();
    if (detail.running) {
      started = performance.now();
      finish = 0;
      el("scan-meter").classList.remove("hidden");
      meterTimer = setInterval(showTime, 1000);
      window.updateScanMeter({ percent: 0 });
    }
    if (detail.running) {
      el("log").hidden=true;
      el("log").open=false;
      el("log").querySelector("pre").textContent="";
      el("tool-note").textContent="";
    }
    for (const id of ["language","region-preset","place-search","search-btn","timeline","check-acc","history",...fields]) el(id).disabled=detail.running;
    el("map-section").inert = detail.running;
    for (const a of document.querySelectorAll("#sites a,#case-scan,#choose-area")) a.inert = detail.running;
    if (hindi) language();
  });
  window.scanProgress=message=>{
    const year=message.match(/\b20\d{2}\b/)?.[0] || "";
    const count=message.match(/\d+\/\d+/)?.[0] || "";
    const steps=[
      [/cached Hansen/i,"Reusing saved Hansen data","सहेजे गए Hansen आँकड़ों का उपयोग"],
      [/Hansen/i,"Checking a second satellite record","दूसरे उपग्रह के आँकड़ों से मिलान"],
      [/detecting/i,"Comparing tree cover","हरित आवरण की तुलना"],
      [/cloud-masked/i,"Filtering clouds and shadows","बादल और छाया हटा रहे हैं"],
      [/cached/i,"Reusing saved imagery","सहेजी गई तस्वीरें पढ़ रहे हैं"],
      [/reading/i,"Loading satellite images","उपग्रह की तस्वीरें आ रही हैं"],
      [/.*/,"Finding usable images","उपयुक्त तस्वीरें खोज रहे हैं"]
    ];
    const stage=steps.find(([pattern])=>pattern.test(message));
    showStatus([stage[hindi?2:1],/Hansen|detecting/i.test(message)?"":year,count].filter(Boolean).join(" · "));
    el("log").hidden=false;
    el("log").querySelector("pre").textContent+=message+"\n";
  };
})();
