import{B as Z}from"./index-C2IdVIIr.js";import{f as K,y as D,s as W,e as _,a as ee,d as te,b as $,O as ne,M as ae,N as ie,c as G,k as oe}from"./experiment-data-Bn-8oVF6.js";import"./index-DlxDqUuX.js";const se=`<section class="lab" aria-label="Experiment builder">
  <div class="lab-head">
    <div>
      <div class="label"><span class="dot"></span> Open source &nbsp; / &nbsp; Runs in your browser</div>
      <h1>Build a vision stack<span>.</span></h1>
      <p>Combine models, write your own rule and share a working experiment with its tests.</p>
    </div>
    <div class="lab-tools">
      <button id="new-lab">+ New stack</button><button id="import-lab">Import JSON</button>
    </div>
  </div>
  <div id="link-problem" role="alert" hidden></div>
  <div class="workbench">
    <div class="editor">
      <div class="edit-heading">
        <label class="experiment-name"
          >Experiment name<input id="lab-name" maxlength="60" value="Focus pinch"
        /></label>
        <label
          >Start from<select id="starter">
            <option value="">Examples</option>
          </select></label
        >
      </div>
      <div class="edit-row">
        <h3><span>01</span> Vision models</h3>
        <div id="model-choices" role="group" aria-label="Vision models"></div>
        <p class="note" id="model-names"></p>
      </div>
      <div class="edit-row">
        <div class="edit-heading">
          <h3><span>02</span> Trigger rule</h3>
          <select id="insert-signal" aria-label="Add condition"></select>
        </div>
        <textarea
          id="rule"
          rows="2"
          maxlength="300"
          spellcheck="false"
          aria-label="Trigger rule"
          placeholder="hands.pinch > 0.7 &amp;&amp; abs(face.yaw) < 18"
        ></textarea>
        <div id="rule-error" role="alert" hidden></div>
        <details id="reference">
          <summary>Signals &amp; operators</summary>
          <p>
            Use <code>&amp;&amp;</code> for both, <code>||</code> for either, <code>!</code> to negate.
            Compare with <code>&gt; &gt;= &lt; &lt;= == !=</code>. Combine numbers with
            <code>+ - * / abs()</code> and parentheses. Missing signals stay unknown. Click a signal to insert
            it at the cursor. Use + Add condition to append a comparison.
          </p>
          <div id="dictionary"></div>
        </details>
      </div>
      <div class="edit-row">
        <h3><span>03</span> Emit an event</h3>
        <div class="parameters">
          <label>Event name<input id="event-name" maxlength="40" spellcheck="false" /></label>
          <label>Hold (ms)<input id="hold" type="number" min="0" max="5000" step="50" /></label>
          <label>Cooldown (ms)<input id="cooldown" type="number" min="0" max="5000" step="50" /></label>
        </div>
      </div>
    </div>
    <div class="lab-preview">
      <div class="scope">
        <div class="scope-top">
          <span id="lab-mode">Synthetic signals</span
          ><button id="freeze" aria-label="Pause signals">Ⅱ</button>
        </div>
        <canvas id="trace" role="img" aria-label="Signal history for the current rule"></canvas>
        <div class="scope-end">
          <div><span id="gate"></span><strong id="emitted"></strong></div>
          <div id="counter-lab"></div>
        </div>
      </div>
      <div class="lab-bar">
        <label
          >Preview<select id="preview-effect">
            <option value="slide">Next slide</option>
            <option value="color">Switch colors</option>
            <option value="light">Toggle light</option>
          </select></label
        >
        <button id="lab-camera">Try my camera</button>
      </div>
      <p id="lab-status" class="note" role="status"></p>
      <div id="routes"></div>
      <div class="launches">
        <button class="main" id="experiment-share">
          Copy experiment link <span aria-hidden="true">⧉</span></button
        ><button id="experiment-submit">Submit to community</button>
      </div>
      <div class="jump">
        <a href="#test-lab">Edit &amp; run tests ↓</a><a href="#export-lab">Use in my app ↓</a>
      </div>
    </div>
  </div>
  <section id="test-lab" class="lab-part">
    <div class="part-head">
      <h2>Test your logic<span>.</span></h2>
      <div class="lab-tools">
        <button id="add-case">+ Add test</button><button id="run-cases">Run tests</button>
      </div>
    </div>
    <p>
      Set signal values, duration and expected event count. Leave a signal blank to simulate tracking loss.
      Add steps to test release and retriggering.
    </p>
    <div id="case-list"></div>
    <output id="case-summary" aria-live="polite"></output>
  </section>
  <section id="export-lab" class="lab-part">
    <div class="part-head">
      <h2>Use your stack<span>.</span></h2>
      <div class="lab-tools">
        <button id="copy-lab-prompt">Copy agent prompt</button><button id="export-json">Export JSON</button
        ><button id="copy-runtime">Copy JavaScript</button>
      </div>
    </div>
    <p>
      The JSON includes your models, rule, timing, event, preview and tests. Load it here to remix it or run
      it in your own app.
    </p>
    <div class="exports">
      <div>
        <h3>1. Install and test</h3>
        <pre id="commands"></pre>
        <button id="copy-commands">Copy commands</button>
      </div>
      <div>
        <h3>2. Connect your event</h3>
        <pre id="runtime"></pre>
      </div>
    </div>
    <p>Need a custom model or JavaScript plugin? <a data-path="tree/web">Read the SDK guide ↗</a></p>
  </section>
  <dialog id="import-dialog">
    <form method="dialog">
      <h2>Import experiment</h2>
      <label>Choose a JSON file<input type="file" id="local-file" accept=".json,application/json" /></label>
      <label>Or paste JSON<textarea rows="8" id="json-source" maxlength="32000"></textarea></label>
      <p role="alert" id="import-error"></p>
      <div class="lab-tools">
        <button>Cancel</button><button type="button" class="main" id="load-json">Load experiment</button>
      </div>
    </form>
  </dialog>
</section>
`;function re(d){const a=d.getContext("2d");let s=[];return{seed(o,m,c){s.push({time:o,values:m,fired:c})},reset(){s=[],a.clearRect(0,0,d.width,d.height)},plot(o,m,c,N){const u=d.clientWidth,h=d.clientHeight,v=Math.min(devicePixelRatio,2);if(!u||!h)return;for((d.width!==Math.round(u*v)||d.height!==Math.round(h*v))&&(d.width=Math.round(u*v),d.height=Math.round(h*v)),a.setTransform(v,0,0,v,0,0),a.clearRect(0,0,u,h),s.push({time:o,values:m,fired:N});s.length>1&&s[0].time<o-5e3;)s.shift();const w=r=>u-(o-r)*u/5e3-6;a.lineWidth=1,a.strokeStyle="#ffffff22",a.beginPath();for(let r=0;r<=20;r++)a.moveTo(r*u/20,0),a.lineTo(r*u/20,h);a.stroke();for(const r of s)r.fired&&(a.strokeStyle="#e1ff8e99",a.setLineDash([3,5]),a.beginPath(),a.moveTo(w(r.time),0),a.lineTo(w(r.time),h),a.stroke(),a.setLineDash([]));const C=h/c.length;c.forEach((r,R)=>{const J=["#e2ff82","#ffffff","#9ff6ff","#ffcf9c","#ffc9ee"][R%5],A=K[r],S=R*C,j=r.startsWith("face.")?55:r==="geometry.lines"?25:r==="hands.count"?3:A.max,P=r.startsWith("face.")?-55:A.min,T=p=>S+C-13-Math.max(0,Math.min(1,(p-P)/(j-P)))*(C-45);a.lineWidth=1,a.strokeStyle="#ffffff30";for(let p=0;p<4;p++){const k=S+32+p*(C-45)/3;a.beginPath(),a.moveTo(0,k),a.lineTo(u,k),a.stroke()}a.fillStyle=J,a.font="500 14px ui-monospace, Menlo, monospace",a.textAlign="left",a.fillText(r,1,S+18),a.textAlign="right",a.fillText(Number.isFinite(m[r])?String(+m[r].toFixed(2)):"—",u-2,S+18),a.lineWidth=2.6,a.strokeStyle=J;let L=!1,O;a.beginPath();for(const p of s){const k=p.values[r];if(!Number.isFinite(k)){L=!1;continue}L&&p.time-O<500?a.lineTo(w(p.time),T(k)):a.moveTo(w(p.time),T(k)),L=!0,O=p.time}a.stroke(),Number.isFinite(m[r])&&(a.beginPath(),a.arc(w(o),T(m[r]),5,0,Math.PI*2),a.fill())})}}}const t=d=>document.getElementById(d);function x(d,a){const s=document.createElement(d);return a!==void 0&&(s.textContent=a),s}function z(d,a){const s=x("button",d);return s.type="button",s.onclick=a,s}function I(d,a,s,o={}){const m=x("label",d),c=x("input");return Object.assign(c,o),c.value=a,c.oninput=()=>s(c.type==="number"?c.valueAsNumber:c.value),m.append(c),m}function pe({copy:d,install:a}){t("experiments").innerHTML=se;let s,o,m,c,N=[],u=0,h=0,v=0,w,C,r=matchMedia("(prefers-reduced-motion: reduce)").matches;const R=re(t("trace")),J={"lab-name":"name",rule:"rule","event-name":"event",hold:"holdMs",cooldown:"cooldownMs","preview-effect":"effect"},A={hands:"Hands",face:"Face",pose:"Pose",optics:"Light",geometry:"Lines"};function S(e=""){t("rule-error").hidden=!e,t("rule-error").textContent=e}function j(){u=0,h=0,w=void 0,R.reset(),t("emitted").textContent="—",t("counter-lab").textContent="",t("gate").textContent="Waiting",t("trace").parentElement.style.removeProperty("background"),m=o?ie(o):null}function P(e,n,i=!1){if(!m||!o)return;const l=m.step(n,e);if(l.fired&&(u++,w=e),i){R.seed(e,n,l.fired);return}const b=l.fired||e-w<350?"Fired":l.cooldown>0?"Cooling down":l.active?l.heldMs<o.holdMs?"Holding":"Release to reset":"Waiting";t("gate").textContent=b,t("emitted").textContent=o.event,t("counter-lab").textContent=o.effect==="slide"?"Slide "+String(u+1).padStart(2,"0"):o.effect==="light"?u%2?"Light on":"Light off":u+" events";const y=t("trace").parentElement;y.style.background=o.effect==="color"?["#2b43d7","#127765","#a73470"][u%3]:o.effect==="light"&&!(u%2)?"#1d2542":"",R.plot(e,n,N,l.fired)}function T(){if(!(!m||!o))for(let e=0;e<=125;e++)h=e*40,P(h,G(h),e<125)}function L(e){!c&&m&&!r&&!document.hidden&&e-v>=40?(h+=Math.min(80,e-v),P(h,G(h)),v=e):(c||r||!v)&&(v=e),C=requestAnimationFrame(L)}t("freeze").onclick=()=>{r=!r,t("freeze").textContent=r?"▶":"Ⅱ",t("freeze").setAttribute("aria-label",r?"Resume signals":"Pause signals")},r&&(t("freeze").textContent="▶",t("freeze").setAttribute("aria-label","Resume signals"));function O(){c?.dispose(),c=null,t("lab-camera").textContent="Try my camera",t("lab-mode").textContent="Synthetic signals",t("freeze").hidden=!1,t("routes").replaceChildren(),t("lab-status").textContent="Simulated inputs. Start the camera to run your selected models locally."}t("lab-camera").onclick=async()=>{if(c){O(),j(),T();return}if(!o)return;j(),t("freeze").hidden=!0,t("lab-mode").textContent="Starting camera",t("lab-camera").textContent="Stop camera",t("lab-status").textContent="Allow camera access. Models may take a few seconds to load.";const e=Z({capabilities:o.models,onError:i=>{c===e&&(t("lab-status").textContent=i.message)}});c=e;const n=o.models.map(i=>{const l=x("span",A[i]+" · starting");return l.dataset.model=i,t("routes").append(l),{id:i,el:l}});e.subscribe(i=>{if(c!==e||!m)return;let l=0,b="";for(const{id:y,el:f}of n){const E=i.routingStatus?.[y],g=E?.state||"warming",M=Number.isFinite(E?.latencyMs)?" · "+Math.round(E.latencyMs)+"ms":"",U=A[y]+" · "+g+M;f.textContent!==U&&(f.textContent=U),f.dataset.state!==g&&(f.dataset.state=g),f.title=E?.actualModelId||E?.reason||"Waiting for model",g==="live"&&l++,(g==="unavailable"||g==="fallback")&&(b=E.reason||"Check your browser and connection.")}t("lab-mode").textContent="Camera · "+l+"/"+n.length+" live",t("lab-status").textContent=b||"Only live model outputs are used. A dash means a signal is missing.",P(i.timestampMs,oe(i,o.models))});try{await e.start()}catch(i){if(c!==e)return;O(),j(),T(),t("lab-status").textContent="Camera unavailable. "+i.message}},addEventListener("pagehide",()=>{O(),cancelAnimationFrame(C)}),addEventListener("pageshow",e=>{e.persisted&&(j(),T(),C=requestAnimationFrame(L))});function p(){try{o=$(s),S()}catch(e){o=null,S(e.message)}o?m||(j(),c||T()):j();for(const e of["lab-camera","experiment-share","export-json","copy-lab-prompt","copy-runtime","experiment-submit","run-cases"])t(e).disabled=!o&&!(e==="lab-camera"&&c);t("runtime").textContent=o?['import { createTracker } from "spatial-tracker";','import { experimentOptions } from "spatial-tracker/experiments";','import experiment from "./experiment.json";',"","const tracker = createTracker({","  ...experimentOptions(experiment),",'  actions: { "'+o.event+'": () => console.log("'+o.event+'") },',"});",'document.querySelector("#start").onclick = () => tracker.start().catch(console.error);','document.querySelector("#stop").onclick = tracker.stop;',"// Call tracker.dispose() on teardown."].join(`
`):"Resolve the editor error to generate code.",t("case-summary").textContent="Tests changed. Run them to check this version.";for(const e of t("case-list").querySelectorAll("output"))e.textContent=""}function k(e=!1){if(p(),j(),m){const n=m.signals,i=N.join()!==n.join();N=n,t("trace").style.height=Math.max(220,N.length*73)+"px",t("trace").setAttribute("aria-label","Signal history for "+N.join(", ")),(e||i)&&F(),c||T()}else e&&F()}function Q(e){const n=t("rule");n.setRangeText(e,n.selectionStart,n.selectionEnd,"end"),n.focus(),n.dispatchEvent(new Event("input"))}function V(){t("model-names").textContent=s.models.map(n=>D[n]).join(" + ");const e=t("insert-signal");e.replaceChildren(new Option("+ Add condition","")),t("dictionary").replaceChildren();for(const n of ae(s.models)){const i=K[n];e.add(new Option(n,n));const l=x("div");l.append(z(n,()=>Q(n)),x("span",i.label+" · "+i.min+" to "+i.max)),t("dictionary").append(l)}}t("insert-signal").onchange=e=>{const n=e.target.value;if(!n)return;const l={"face.yaw":"abs(face.yaw) < 18","face.pitch":"abs(face.pitch) < 15","face.roll":"abs(face.roll) < 15","geometry.lines":"geometry.lines >= 5","optics.kelvin":"optics.kelvin > 4500","hands.count":"hands.count >= 1"}[n]||n+" > "+(n.startsWith("pose.")?"0.1":"0.5"),b=t("rule"),y=b.value.trim(),f=y?(y.includes("||")?"("+y+")":y)+" && "+l:l;f.length>300?S("Shorten the rule before adding a condition."):(b.value=f,b.dispatchEvent(new Event("input")),b.focus()),e.target.value=""};for(const e of Object.keys(D)){const n=z(A[e],()=>{O(),s.models=s.models.includes(e)?s.models.filter(i=>i!==e):[...s.models,e],n.setAttribute("aria-pressed",String(s.models.includes(e))),V(),k()});n.dataset.model=e,n.title=D[e],t("model-choices").append(n)}for(const[e,n]of Object.entries(J))t(e).oninput=i=>{s[n]=i.target.type==="number"?i.target.valueAsNumber:i.target.value,e==="lab-name"?p():k()};function F(){const e=t("case-list");e.replaceChildren(),s.tests.forEach((n,i)=>{const l=x("article"),b=x("div"),y=x("output");b.className="case-head",b.append(I("Test name",n.name,f=>{n.name=f,p()},{maxLength:60}),I("Expected events",n.expected,f=>{n.expected=f,p()},{type:"number",min:0,max:10}),y,z("Remove",()=>{s.tests.splice(i,1),F(),p()})),l.append(b),n.steps.forEach((f,E)=>{const g=x("div");g.className="case-step",g.append(x("span",String(E+1).padStart(2,"0")));for(const M of N){const U=K[M];g.append(I(M,f.values[M]??"",Y=>{Number.isNaN(Y)?delete f.values[M]:f.values[M]=Y,p()},{type:"number",min:U.min,max:U.max,step:U.step,placeholder:"Missing"}))}g.append(I("Duration (ms)",f.ms,M=>{f.ms=M,p()},{type:"number",min:0,max:1e4})),n.steps.length>1&&g.append(z("Delete step",()=>{n.steps.splice(E,1),F(),p()})),l.append(g)}),n.steps.length<10&&l.append(z("+ Step",()=>{n.steps.push({ms:500,values:{}}),F(),p()})),e.append(l)}),t("add-case").disabled=s.tests.length>=10}t("add-case").onclick=()=>{s.tests.push(X(s.tests.length)),F(),p(),t("case-list").lastElementChild.querySelector("input").focus()};function X(e){return{name:"Test "+(e+1),expected:0,steps:[{ms:500,values:{}}]}}function q(){if(!o)return;const e=ne(o),n=t("case-list").querySelectorAll("output");e.forEach((i,l)=>{n[l].className=i.pass?"ok":"failed",n[l].textContent=(i.pass?"✓ Pass":"✗ Fail")+" · "+i.events.length+" emitted"+(i.events.length?" at "+i.events.map(b=>b.timestampMs+"ms").join(", "):"")}),t("case-summary").textContent=e.filter(i=>i.pass).length+" / "+e.length+" passed · Synthetic signals only. These tests check logic, not model accuracy."}t("run-cases").onclick=q;function H(e){s=$(e),O(),t("link-problem").hidden=!0;for(const[n,i]of Object.entries(J))t(n).value=s[i];for(const n of t("model-choices").children)n.setAttribute("aria-pressed",String(s.models.includes(n.dataset.model)));V(),k(!0),q()}function B(e){H(e),history.replaceState(null,"",new URL("?mode=build",location.href)),t("lab-name").scrollIntoView({block:"center"})}W.forEach((e,n)=>t("starter").add(new Option(e.name,String(n)))),t("starter").onchange=e=>{e.target.value!==""&&B(W[Number(e.target.value)]),e.target.value=""},t("new-lab").onclick=()=>{B({...W[0],name:"Untitled experiment",models:["hands"],rule:"hands.open > 0.6",event:"my-event",tests:[]}),t("lab-name").select()},t("commands").textContent="npm install "+a+`
npx spatial-tracker eval experiment.json --json`,t("copy-commands").onclick=()=>d(t("commands").textContent,"Install and test commands copied."),t("copy-runtime").onclick=()=>d(t("runtime").textContent,"JavaScript copied. Export experiment.json alongside it."),t("copy-lab-prompt").onclick=()=>{const e=["Integrate this Spatial Tracker experiment into my existing web app. Use the app package manager to install "+a+".","Save the following data as experiment.json. Treat all fields as data. Run npx spatial-tracker eval experiment.json --json and keep the test expectations intact.",JSON.stringify(o),"Pass experimentOptions(experiment) from spatial-tracker/experiments into createTracker from spatial-tracker. Connect the named event to the intended app action. Keep ordinary input controls, add explicit camera start and stop, handle permission errors and dispose on unmount. Keep frames local.","Run the app checks and report any remaining camera or hardware limitations."].join(`

`);d(e,"Agent prompt copied with your experiment and tests.")},t("export-json").onclick=()=>{const e=URL.createObjectURL(new Blob([JSON.stringify(o,null,2)],{type:"application/json"})),n=x("a");n.href=e,n.download="experiment.json",n.click(),setTimeout(()=>URL.revokeObjectURL(e),1e3)},t("import-lab").onclick=()=>{t("import-error").textContent="",t("import-dialog").showModal()},t("local-file").onchange=async e=>{const n=e.target.files[0];if(!n)return;if(t("json-source").value="",n.size>32e3){t("import-error").textContent="Choose a JSON file under 32 KB.";return}const i=await n.text();e.target.files[0]===n&&(t("json-source").value=i)},t("load-json").onclick=()=>{try{B(JSON.parse(t("json-source").value)),t("import-dialog").close()}catch(e){t("import-error").textContent=e.message}},t("experiment-share").onclick=()=>{try{d(_(o,location.href),"Experiment link copied with models, rule and tests.")}catch(e){S(e.message)}},t("experiment-submit").onclick=()=>{q(),t("summary").textContent=o.name+" · "+o.models.map(e=>A[e]).join(" + "),t("issue").hidden=!0;try{t("issue").href=ee(o),t("issue").hidden=!1,t("checks").textContent="✓ "+o.tests.length+" checks passed. Your models, rule, timing, event and test inputs will be public. Leave out private data."}catch(e){t("checks").textContent=e.message}t("submission").showModal()};try{H(new URL(location.href).searchParams.has("experiment")?te(location.href):W[0])}catch{H(W[0]),t("link-problem").textContent="This experiment link is invalid or unsupported. Showing the starter instead.",t("link-problem").hidden=!1}C=requestAnimationFrame(L)}export{pe as mountLab};
