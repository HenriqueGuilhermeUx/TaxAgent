/**
 * Minimal browser client for "emitir nota por mensagem ou áudio".
 * The API key lives only in memory of this tab. Nothing is emitted without the explicit "Confirmar" click.
 * NOTE: the inline script must not use backticks or template placeholders (this file is a TS template literal).
 */
export function conversationalInvoiceHtml(): string {
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>TaxAgent · Emitir nota por mensagem ou áudio</title>
<style>
:root{--bg:#0b1220;--card:#111a2e;--line:#22304d;--text:#e8eefc;--muted:#9fb0d0;--accent:#5b8cff;--ok:#2fbf71;--warn:#f0b429;--err:#ef5350}
*{box-sizing:border-box}body{margin:0;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:var(--bg);color:var(--text)}
main{max-width:720px;margin:0 auto;padding:24px 16px 64px}h1{font-size:22px;margin:0 0 4px}p.sub{color:var(--muted);margin:0 0 20px}
.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:16px;margin-bottom:14px}
label{display:block;font-size:13px;color:var(--muted);margin:10px 0 4px}input,textarea,select{width:100%;font-family:inherit;padding:10px;border-radius:10px;border:1px solid var(--line);background:#0d1527;color:var(--text);font-size:15px}
textarea{min-height:96px;resize:vertical}.row{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px}
button{border:0;border-radius:10px;padding:11px 16px;font-size:15px;font-weight:600;cursor:pointer;background:#1c2a47;color:var(--text)}
button.primary{background:var(--accent);color:#fff}button.ok{background:var(--ok);color:#06210f}button.rec{background:var(--err);color:#fff}button:disabled{opacity:.5;cursor:default}
.summary{font-size:16px;line-height:1.5}.muted{color:var(--muted);font-size:13px}.warn{color:var(--warn);font-size:13px}.err{color:var(--err)}
.q{margin-top:10px}.pill{display:inline-block;font-size:12px;padding:2px 8px;border-radius:999px;background:#1c2a47;color:var(--muted)}
pre{white-space:pre-wrap;word-break:break-word;font-size:12px;color:var(--muted)}
</style></head><body><main>
<h1>Emitir nota por mensagem ou áudio</h1>
<p class="sub">Escreva ou grave: <em>"Emite uma nota de 2.500 reais para Acme LTDA, CNPJ ..., de consultoria empresarial referente a novembro, sem retenção de ISS."</em> Nada é emitido sem a sua confirmação.</p>

<div class="card">
  <label for="companyId">Company ID</label><input id="companyId" autocomplete="off"/>
  <label for="apiKey">API key (fica só na memória desta aba)</label><input id="apiKey" type="password" autocomplete="off"/>
  <label for="environment">Ambiente</label><select id="environment"><option value="test">Produção Restrita (teste)</option></select>
</div>

<div class="card">
  <label for="message">Pedido</label><textarea id="message" placeholder="Emite uma nota de..."></textarea>
  <div class="row"><button class="primary" id="send">Entender pedido</button><button id="rec">🎙️ Gravar áudio</button><span id="audioState" class="muted"></span></div>
</div>

<div class="card" id="result" hidden></div>
<div class="card" id="final" hidden></div>

<script>
(function(){
  var $=function(id){return document.getElementById(id)};
  var state={answers:{},draft:null,recorder:null,chunks:[]};
  function esc(v){return String(v==null?'':v).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})}
  function auth(){var key=$('apiKey').value.trim();if(!key)throw new Error('Informe a API key.');if(!$('companyId').value.trim())throw new Error('Informe o Company ID.');return key}
  async function call(path,opts){var key=auth();var headers={accept:'application/json',authorization:'Bearer '+key};var body=opts.form;if(!body&&opts.json!==undefined){headers['content-type']='application/json';body=JSON.stringify(opts.json)}if(opts.idem)headers['idempotency-key']=opts.idem;var r=await fetch(path,{method:'POST',headers:headers,body:body,cache:'no-store'});var text=await r.text();var data;try{data=text?JSON.parse(text):{}}catch(e){data={message:text}}if(!r.ok)throw new Error((data&&data.message?[].concat(data.message).join('; '):'HTTP '+r.status));return data}
  function showError(e){var box=$('result');box.hidden=false;box.innerHTML='<p class="err">'+esc(e&&e.message||e)+'</p>'}
  function render(d){
    state.draft=d;var box=$('result');box.hidden=false;$('final').hidden=true;var html='';
    if(d.transcript)html+='<p class="muted">Transcrição: “'+esc(d.transcript)+'”</p>';
    (d.warnings||[]).forEach(function(w){html+='<p class="warn">⚠ '+esc(w)+'</p>'});
    if(d.status==='ready_to_confirm'){
      html+='<p class="summary">'+esc(d.summary)+'</p><div class="row"><button class="ok" id="confirm">Confirmar e emitir</button><button id="cancel">Corrigir</button></div><p class="muted">Ao confirmar, o pedido segue para o Fiscal Autopilot com todos os gates (classificação, Tax Decision, A1, permissões).</p>';
    }else if(d.status==='needs_input'){
      html+='<p><span class="pill">Faltam informações</span></p>';
      (d.questions||[]).forEach(function(q){html+='<div class="q"><label>'+esc(q.prompt)+'</label>';if(q.options&&q.options.length){html+='<select data-field="'+esc(q.field)+'"><option value="">Escolha…</option>'+q.options.map(function(o){return '<option value="'+esc(o.value)+'">'+esc(o.label)+'</option>'}).join('')+'</select>'}else{html+='<input data-field="'+esc(q.field)+'"/>'}html+='</div>'});
      html+='<div class="row"><button class="primary" id="answer">Continuar</button></div>';
    }else{html+='<p>'+esc(d.next_action&&d.next_action.message)+'</p>'}
    box.innerHTML=html;
    if($('confirm'))$('confirm').onclick=confirmDraft;
    if($('cancel'))$('cancel').onclick=function(){box.hidden=true;$('message').focus()};
    if($('answer'))$('answer').onclick=function(){var fields=box.querySelectorAll('[data-field]');var map={customer:'customer_name',customer_tax_id:'customer_tax_id',customer_name:'customer_name',customer_city_code:'customer_city_code',customer_id:'customer_id',amount:'amount',description:'description'};fields.forEach(function(el){var v=el.value.trim();if(!v)return;var key=map[el.getAttribute('data-field')]||el.getAttribute('data-field');if(key==='amount'){v=Number(v.replace(/\\./g,'').replace(',','.'))}state.answers[key]=v});if(d.transcript&&!$('message').value.trim())$('message').value=d.transcript;sendText()};
  }
  async function sendText(){try{var msg=$('message').value.trim();if(!msg)throw new Error('Escreva o pedido ou grave um áudio.');var d=await call('/v1/fiscal/conversational/draft',{json:{company_id:$('companyId').value.trim(),environment:$('environment').value,message:msg,answers:Object.keys(state.answers).length?state.answers:undefined}});render(d)}catch(e){showError(e)}}
  async function sendAudio(blob){try{var form=new FormData();form.append('company_id',$('companyId').value.trim());form.append('environment',$('environment').value);var ext=(blob.type.indexOf('ogg')>=0)?'ogg':(blob.type.indexOf('mp4')>=0?'m4a':'webm');form.append('audio',blob,'pedido.'+ext);$('audioState').textContent='Transcrevendo…';var d=await call('/v1/fiscal/conversational/draft/audio',{form:form});$('audioState').textContent='';state.answers={};if(d.transcript)$('message').value=d.transcript;render(d)}catch(e){$('audioState').textContent='';showError(e)}}
  async function confirmDraft(){var d=state.draft;var btn=$('confirm');btn.disabled=true;try{var idem='conv-'+(crypto.randomUUID?crypto.randomUUID():String(Date.now()));var r=await call('/v1/fiscal/conversational/confirm',{json:{autopilot_request:d.autopilot_request,confirmation_hash:d.confirmation_hash},idem:idem});var a=r.autopilot||{};var f=$('final');f.hidden=false;var q=a.question?'<p>O Autopilot precisa de mais uma resposta: <strong>'+esc(a.question.prompt)+'</strong> (Fiscal Intent '+esc(a.id)+')</p>':'';f.innerHTML='<p><span class="pill">Fiscal Intent '+esc(a.id||'')+'</span> <span class="pill">'+esc(a.status||'')+'</span></p>'+q+'<pre>'+esc(JSON.stringify(a,null,2))+'</pre>';state.answers={}}catch(e){btn.disabled=false;showError(e)}}
  $('send').onclick=function(){state.answers={};sendText()};
  $('rec').onclick=async function(){
    if(state.recorder&&state.recorder.state==='recording'){state.recorder.stop();return}
    try{auth();var stream=await navigator.mediaDevices.getUserMedia({audio:true});var type=['audio/webm;codecs=opus','audio/ogg;codecs=opus','audio/mp4'].find(function(t){return window.MediaRecorder&&MediaRecorder.isTypeSupported(t)})||'';var rec=new MediaRecorder(stream,type?{mimeType:type}:undefined);state.chunks=[];rec.ondataavailable=function(ev){if(ev.data&&ev.data.size)state.chunks.push(ev.data)};rec.onstop=function(){stream.getTracks().forEach(function(t){t.stop()});$('rec').textContent='🎙️ Gravar áudio';$('rec').className='';sendAudio(new Blob(state.chunks,{type:rec.mimeType||'audio/webm'}))};state.recorder=rec;rec.start();$('rec').textContent='⏹ Parar e enviar';$('rec').className='rec';$('audioState').textContent='Gravando…'}catch(e){showError(e)}
  };
})();
</script>
</main></body></html>`;
}
