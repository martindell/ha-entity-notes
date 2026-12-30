const fs=require('fs'),vm=require('vm'),assert=require('assert');
let source=fs.readFileSync('custom_components/entity_notes/entity-notes.js','utf8');
new vm.Script(source);console.log('PASS: public frontend parses without configuration substitution');
source=source.slice(0,source.indexOf('// Register the custom element'))+'\nglobalThis.Card = EntityNotesCard;';
const ctx={console,URL,window:{location:{origin:'https://ha.local'},dispatchEvent(e){(this._events=this._events||[]).push(e);},addEventListener(){},removeEventListener(){}},CustomEvent:class{constructor(type,opts){this.type=type;this.detail=opts&&opts.detail;}},document:{querySelector:()=>null},HTMLElement:class{attachShadow(){this.shadowRoot={}}},setTimeout:()=>0,Event:class{},alert:()=>{}};vm.createContext(ctx);vm.runInContext(source,ctx);
function card(){const c=new ctx.Card();c.noteLoaded=true;const els={};c.shadowRoot.querySelector=s=>els[s]??=({value:'',innerHTML:'',style:{},classList:{add(){},remove(){},contains(){return false},toggle(){}},focus(){},addEventListener(){},removeEventListener(){},appendChild(){},getBoundingClientRect(){return{top:0,height:0}},setAttribute(){},closest(){return null}});c.getAttribute=n=>n==='entity-id'?'sensor.test':null;for(const n of ['updateTimestampDisplay','updateCharCount','updateButtonVisibility','updateEditControlsVisibility','updateCharCountVisibility','updateUndoRedoButtons','autoResize'])c[n]=()=>{};return c;}
(async()=>{
// The public module may run before HA has populated the current user. Only
// successful, authenticated settings requests may start the dialog observer.
for (const role of ['member', 'denied', 'admin']) {
    const script = fs.readFileSync('custom_components/entity_notes/entity-notes.js', 'utf8');
    const requests = [];
    const root = {querySelectorAll: () => []};
    const ha = {shadowRoot:root, hass:{
        user: {is_admin: role !== 'member'},
        callApi: async (method, path) => {
            requests.push([method,path]);
            if (role === 'denied') throw {status_code:403};
            return {excludedEntities:['sensor.sample'], debug:false};
        }
    }};
    const page = {window:{addEventListener(){}}, console:{log(){}, warn(){}},
        document:{readyState:'complete',querySelector: () => ha},
        HTMLElement:class{}, customElements:{get:()=>null,define(){}},
        setTimeout(){},setInterval(){}, MutationObserver:class{observe(){}}};
    vm.runInNewContext(script, page);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepStrictEqual(requests,role === 'member' ? [] : [['GET','entity_notes/config']]);
    assert.equal(Boolean(page.window.entityNotes.observer),role === 'admin');
    assert.equal(page.window.entityNotes.excludedEntities.length,role === 'admin' ? 1 : 0);
}
console.log('PASS: editor starts only after an admin settings request succeeds');
{
    const note = card();
    const settings = ctx.window.entityNotes;
    Object.assign(settings, {inheritDeviceNotes:true, enableDeviceNotes:true, maxNoteLength:10000, confirmDelete:true});
    for (const type of ['device', 'device_type']) {
        const deviceCard = card();
        deviceCard.getAttribute = name => ({type, 'device-id':'device-1'})[name] ?? null;
        deviceCard.render();
        assert(!deviceCard.shadowRoot.innerHTML.includes('class="entity-notes-inherited"'));
        assert(!deviceCard.shadowRoot.innerHTML.includes('class="entity-notes-override-hint"'));
    }
    note.render();
    assert(note.shadowRoot.innerHTML.includes('class="entity-notes-inherited" hidden'));
    assert(note.shadowRoot.innerHTML.includes('class="entity-notes-override-hint" hidden'));
    assert(!note.shadowRoot.innerHTML.includes('inherited_read_only'));
    settings.translations.en = JSON.parse(fs.readFileSync('custom_components/entity_notes/frontend_translations/en.json','utf8'));
    const requests = [];
    let own = '';
    note.authenticatedFetch = async (url, options) => {
        requests.push([url, options?.method]);
        if (options?.method === 'POST') own = JSON.parse(options.body).note;
        if (options?.method === 'DELETE') own = '';
        return {ok:true,json:async()=>own ? {note:own,has_device_fallback:true} : {note:'',inherited_device_note:{
            device_id:'device-1',device_name:'Pack $& <test>',rendered_note:'Device maintenance note'}}};
    };
    const el = selector => note.shadowRoot.querySelector(selector);
    let addOverride;
    el('.entity-notes-add-override').addEventListener = (_, listener) => { addOverride = listener; };
    note.setupEventListeners();
    await note.loadNote();
    assert.equal(note.showingInherited,true);
    assert.equal(el('.entity-notes-inherited-title').textContent,'Device note from Pack $& <test>');
    assert.equal(el('.entity-notes-source-device').href,'/config/devices/device/device-1');
    assert.equal(el('.entity-notes-textarea').value,'');
    note.switchToEditMode();
    assert.equal(note.isEditing,false);
    await note.saveNote();
    await note.deleteNote();
    assert.equal(requests.length,1);
    addOverride();
    assert.equal(note.showingInherited,false);
    assert.equal(note.isEditing,true);
    assert.equal(el('.entity-notes-textarea').value,'');
    el('.entity-notes-textarea').value = 'Entity override';
    await note.saveNote();
    assert.equal(note.hasExistingNote,true);
    ctx.confirm = message => { assert.equal(message,'Delete this entity note? The device note will be shown again.'); return true; };
    await note.deleteNote();
    assert.equal(note.showingInherited,true);
    assert.equal(el('.entity-notes-textarea').value,'');
    assert.deepStrictEqual(requests, [
        ['/api/entity_notes/sensor.test?include_device_note=1',undefined],
        ['/api/entity_notes/sensor.test','POST'],
        ['/api/entity_notes/sensor.test','DELETE'],
        ['/api/entity_notes/sensor.test?include_device_note=1',undefined],
    ]);
    settings.enableDeviceNotes = false;
    settings.enableDeviceTypeNotes = true;
    note.authenticatedFetch = async (url) => {
        assert(url.endsWith('?include_device_note=1'));
        return {ok:true,json:async()=>({note:'',inherited_device_note:{source:'device_type',manufacturer:'Example',
            model:'Model X',device_id:'device-1',device_name:'Pack',rendered_note:'Shared note'}})};
    };
    await note.loadNote();
    assert.equal(note.showingInherited,true);
    assert.equal(el('.entity-notes-inherited-title').textContent,'Device-type note');
    for (const key of ['inheritDeviceNotes','enableDeviceNotes','enableDeviceTypeNotes','maxNoteLength','confirmDelete']) delete settings[key];
    delete settings.translations.en;
    delete ctx.confirm;
    console.log('PASS: inherited display is read-only, an override starts blank, and deletion restores inheritance');
}
{
    const note = card();
    ctx.window.entityNotes.maxNoteLength = 10000;
    const textarea = note.shadowRoot.querySelector('.entity-notes-textarea');
    const counter = note.shadowRoot.querySelector('.entity-notes-char-count');
    const sent = [];
    const alerts = [];
    const previousAlert = ctx.alert;
    ctx.alert = message => alerts.push(message);
    note.authenticatedFetch = async (_, options) => {
        const {note: saved} = JSON.parse(options.body);
        sent.push(saved);
        return {ok: true, json: async () => ({note: saved})};
    };
    note.updateCharCount = ctx.Card.prototype.updateCharCount;
    const valid = '😀'.repeat(10000);
    textarea.value = valid;
    note.updateCharCount();
    assert.equal(counter.textContent, '10000/10000');
    await note.saveNote();
    textarea.value = valid + 'a';
    await note.saveNote();
    assert.deepStrictEqual(sent, [valid]);
    assert.equal(textarea.value, valid + 'a');
    assert.equal(alerts.length, 1);
    ctx.alert = previousAlert;
    delete ctx.window.entityNotes.maxNoteLength;
    console.log('PASS: emoji count and over-limit draft preservation');
}
{
    const note = card();
    const lines = [];
    const originalConsole = ctx.console;
    ctx.console = {log: line => lines.push(line)};
    ctx.window.entityNotes.debug = true;
    const requests = [];
    note.authenticatedFetch = async (url, options) => {
        requests.push([url, options?.body]);
        return {ok:true, json:async()=>({note:'Private test message'})};
    };
    await note.loadNote();
    await note.saveNote();
    assert.deepStrictEqual(requests, [
        ['/api/entity_notes/sensor.test', undefined],
        ['/api/entity_notes/sensor.test', JSON.stringify({note:'Private test message'})]
    ]);
    assert(lines.length > 0 && !lines.join(' ').includes('Private test message'));
    ctx.console = originalConsole;
    ctx.window.entityNotes.debug = false;
    ctx.window._events = [];
}
console.log('PASS: request URLs omit user names and debug logs omit the draft');
{
    const note = card();
    note.shadowRoot.querySelector('.entity-notes-textarea').value = '{{ user }}';
    let scheduled = false;
    const previous = ctx.setTimeout;
    ctx.setTimeout = () => {scheduled = true;};
    note.updateLivePreview();
    ctx.setTimeout = previous;
    assert.equal(scheduled, false);
    assert.equal(note.shadowRoot.querySelector('.entity-notes-live-preview').innerHTML, '{{ user }}');
}
console.log('PASS: disabled templates preview locally as text');
let c=card();c.shadowRoot.querySelector('.entity-notes-textarea').value='saved A';c.initialState='saved A';c.renderedNote='saved A';c.switchToEditMode();c.shadowRoot.querySelector('.entity-notes-textarea').value='unsaved B';c.switchToViewMode();c.switchToEditMode();c.switchToViewMode();assert.equal(c.shadowRoot.querySelector('.entity-notes-view').innerHTML,'unsaved B');assert.equal(c.initialState,'saved A');console.log('PASS: repeated edit/blur preserves draft rendering and saved baseline');
c=card();ctx.window.entityNotes.hideMarkdownPlaceholder=true;ctx.window.entityNotes.emptyNotePlaceholder='Use "notes" <here>';c.render();assert(!c.shadowRoot.innerHTML.includes('placeholder="Use'));assert.equal(c.shadowRoot.querySelector('.entity-notes-textarea').placeholder,'Use "notes" <here>');assert(c.shadowRoot.innerHTML.includes(':host([context="device-page"]) .entity-notes-container'));assert(c.shadowRoot.innerHTML.includes('class="entity-notes-view entity-notes-formatted hidden"'));console.log('PASS: custom placeholder assigned as text');
assert.equal(c.renderMarkdown('<img src=x onerror=alert(1)>'), '&lt;img src=x onerror=alert(1)&gt;');
for (const url of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,test', 'file:///test']) {
    assert.equal(c.renderMarkdown('[<label>](' + url + ')'), '&lt;label&gt;');
}
for (const url of ['https://example.org/a_(b)/c(d)', 'http://example.org', 'mailto:info@example.org', '/lovelace/home']) {
    assert.equal(c.renderMarkdown('[Label](' + url + ')'),
        '<a href="' + url + '" target="_blank" rel="noopener noreferrer">Label</a>');
}
assert.equal(c.renderMarkdown('[A & B](https://example.org/?a=1&b="2")'),
    '<a href="https://example.org/?a=1&amp;b=&quot;2&quot;" target="_blank" rel="noopener noreferrer">A &amp; B</a>');
console.log('PASS: note HTML and links are escaped and protocol checks allow only supported links');
// Bound the test itself so a regression cannot hang the test runner.
ctx.partialLink = '[Manual](/docs/manual'.padEnd(2000, 'a');
assert.equal(vm.runInContext('new Card().renderMarkdown(partialLink)', ctx, { timeout: 1000 }), ctx.partialLink);
delete ctx.partialLink;
console.log('PASS: unfinished Markdown link renders as text within the time limit');
c=card();c.shadowRoot.querySelector('.entity-notes-textarea').value='draft';c.authenticatedFetch=async()=>({ok:true,json:async()=>({note:'canonical',rendered_note:'canonical',updated_at:123})});await c.saveNote();assert.equal(c.initialState,'canonical');assert.equal(c.shadowRoot.querySelector('.entity-notes-textarea').value,'canonical');console.log('PASS: save uses canonical server text');
c=card();c.initialState='original';c.shadowRoot.querySelector('.entity-notes-textarea').value='oversized';let message;ctx.alert=s=>message=s;c.authenticatedFetch=async()=>({ok:false,status:400,json:async()=>({error:'Note exceeds maximum length'})});await c.saveNote();assert.equal(c.initialState,'original');assert.equal(c.shadowRoot.querySelector('.entity-notes-textarea').value,'oversized');assert.equal(message,'Note exceeds maximum length');console.log('PASS: rejected save preserves draft and displays validation message');
c=card();c.initialState='original';c.renderedNote='original';ctx.window.entityNotes.confirmDelete=false;c.authenticatedFetch=async()=>({ok:true});await c.deleteNote();assert.equal(c.initialState,'');assert.equal(c.renderedNote,'');console.log('PASS: delete clears cached saved state');

// Deleting an unsaved/already-deleted note clears the old draft, but not newer typing.
for (const type of ['entity','device']) {
 for (const hadSavedNote of [false,true]) {
  for (const editWhilePending of [false,true]) {
   c=card();ctx.window.entityNotes.confirmDelete=false;
   c.getAttribute=n=>n==='type'?type:n===type+'-id'?(type==='entity'?'sensor.test':'device1'):null;
   c.hasExistingNote=hadSavedNote;c.initialState=hadSavedNote?'Saved elsewhere':'';c.renderedNote=c.initialState;c.updatedAt=hadSavedNote?123:null;
   const textarea=c.shadowRoot.querySelector('.entity-notes-textarea');textarea.value='Original draft';
   let finish,alerted=false;c.authenticatedFetch=()=>new Promise(resolve=>finish=resolve);ctx.alert=()=>alerted=true;
   const pending=c.deleteNote();if(editWhilePending)textarea.value='Newer draft';
   finish({ok:false,status:404,json:async()=>({status:'not_found'})});await pending;
   assert.equal(textarea.value,editWhilePending?'Newer draft':'');
   assert.equal(c.hasExistingNote,false);assert.equal(c.initialState,'');assert.equal(c.renderedNote,'');assert.equal(c.updatedAt,null);
   assert.equal(c.writePending,false);assert.equal(alerted,false);
  }
 }
}
console.log('PASS: absent entity/device deletion clears unsaved/stale notes and preserves newer drafts');
for (const payload of [null,{}, {error:'Route not found'}, 'invalid-json']) {
 c=card();ctx.window.entityNotes.confirmDelete=false;c.initialState='Saved';c.hasExistingNote=true;
 c.shadowRoot.querySelector('.entity-notes-textarea').value='Draft';let alerted=false;ctx.alert=()=>alerted=true;
 c.authenticatedFetch=async()=>({ok:false,status:404,json:async()=>{if(payload==='invalid-json')throw Error('Invalid JSON');return payload;}});
 await c.deleteNote();assert.equal(c.initialState,'Saved');assert.equal(c.hasExistingNote,true);
 assert.equal(c.shadowRoot.querySelector('.entity-notes-textarea').value,'Draft');assert.equal(alerted,true);assert.equal(c.writePending,false);
}
console.log('PASS: generic and malformed 404 responses remain errors and preserve drafts');

// A new card cannot mutate storage before its first successful load.
assert.equal(new ctx.Card().noteLoaded,false);
c=card();c.noteLoaded=false;c.render();
assert(c.shadowRoot.innerHTML.includes('entity-notes-save" disabled'));
assert(c.shadowRoot.innerHTML.includes('entity-notes-delete" disabled'));
c=card();c.noteLoaded=false;
let resolveLoad,requests=[];
c.authenticatedFetch=(url,options)=>{requests.push({url,options});return new Promise(resolve=>resolveLoad=resolve);};
const loading=c.loadNote();
assert.equal(c.shadowRoot.querySelector('.entity-notes-save').disabled,true);
assert.equal(c.shadowRoot.querySelector('.entity-notes-delete').disabled,true);
await c.saveNote();await c.deleteNote();await c.loadNote();c.switchToEditMode();
assert.equal(c.isEditing,false);assert.equal(requests.length,1);
resolveLoad({ok:true,json:async()=>({note:'Existing note',rendered_note:'Existing note'})});await loading;
assert.equal(c.noteLoaded,true);assert.equal(c.initialState,'Existing note');
assert.equal(c.shadowRoot.querySelector('.entity-notes-save').disabled,false);
console.log('PASS: initial load blocks save, delete, editing and duplicate loads');
for (const networkFailure of [false,true]) {
 c=card();c.noteLoaded=false;
 c.authenticatedFetch=async()=>{if(networkFailure)throw Error('offline');return {ok:false,status:500};};
 await c.loadNote();
 assert.equal(c.noteLoaded,false);assert.equal(c.loadPending,false);
 assert.equal(c.shadowRoot.querySelector('.entity-notes-save').disabled,true);
 assert(c.shadowRoot.querySelector('.entity-notes-view').innerHTML.includes('<button'));
 c.authenticatedFetch=async()=>({ok:true,json:async()=>({note:'Recovered',rendered_note:'Recovered'})});
 await c.loadNote();assert.equal(c.noteLoaded,true);assert.equal(c.initialState,'Recovered');
 assert.equal(c.shadowRoot.querySelector('.entity-notes-save').disabled,false);
}
console.log('PASS: failed initial loads keep writes locked and allow retry');
c=card();assert.equal(c.renderMarkdown('~~strikethrough~~'),'<del>strikethrough</del>');
assert.equal(c.renderMarkdown('~legacy~'),'<del>legacy</del>');
assert.equal(c.renderMarkdown('~~<script>~~'),'<del>&lt;script&gt;</del>');
let formatArea=c.shadowRoot.querySelector('.entity-notes-textarea');
formatArea.value='word';formatArea.selectionStart=0;formatArea.selectionEnd=4;
formatArea.setRangeText=(text)=>{formatArea.value=text;};formatArea.dispatchEvent=()=>{};
c.formatText('strikethrough');assert.equal(formatArea.value,'~~word~~');
console.log('PASS: standard and legacy strikethrough render safely; toolbar uses standard syntax');

// An empty rendered template is a valid result, distinct from a missing result.
c=card();c.authenticatedFetch=async()=>({ok:true,json:async()=>({note:"{{ '' }}",rendered_note:'',updated_at:123})});await c.loadNote();assert.equal(c.renderedNote,'');assert.equal(c.shadowRoot.querySelector('.entity-notes-view').innerHTML,'');c.switchToEditMode();c.switchToViewMode();assert.equal(c.shadowRoot.querySelector('.entity-notes-view').innerHTML,'');c.updateLivePreview();assert.equal(c.shadowRoot.querySelector('.entity-notes-live-preview').innerHTML,'');console.log('PASS: empty template stays empty on load, edit/blur and cached preview');
c=card();c.shadowRoot.querySelector('.entity-notes-textarea').value="{{ '' }}";c.authenticatedFetch=async()=>({ok:true,json:async()=>({note:"{{ '' }}",rendered_note:'',updated_at:123})});await c.saveNote();assert.equal(c.shadowRoot.querySelector('.entity-notes-view').innerHTML,'');console.log('PASS: saved empty template does not show source');
c=card();c.shadowRoot.querySelector('.entity-notes-textarea').value="{{ '' }}";let previewCallback;ctx.window.entityNotes.enableTemplates=true;ctx.setTimeout=fn=>{previewCallback=fn;return 1;};c.authenticatedFetch=async()=>({ok:true,json:async()=>({rendered_note:''})});c.updateLivePreview();await previewCallback();assert.equal(c.shadowRoot.querySelector('.entity-notes-live-preview').innerHTML,'');ctx.setTimeout=()=>0;console.log('PASS: live preview accepts empty server rendering');
c=card();c.updatedAt=123;c.hasExistingNote=true;c.initialState='old';c.shadowRoot.querySelector('.entity-notes-textarea').value='';c.authenticatedFetch=async()=>({ok:true,json:async()=>({note:'',rendered_note:'',updated_at:null})});await c.saveNote();assert.equal(c.updatedAt,null);assert.equal(c.initialState,'');assert.equal(c.hasExistingNote,false);console.log('PASS: clearing through Save removes timestamp');

// Keep promises pending to reproduce slow responses deterministically.
for (const firstAction of ['saveNote', 'deleteNote']) {
    c=card();ctx.window.entityNotes.confirmDelete=false;
    const textarea=c.shadowRoot.querySelector('.entity-notes-textarea');
    textarea.value='original';c.initialState='original';c.isEditing=true;
    let finish,calls=0;c.authenticatedFetch=()=>{calls++;return new Promise(resolve=>finish=resolve);};
    const pending=c[firstAction]();
    assert.equal(c.shadowRoot.querySelector('.entity-notes-save').disabled,true);
    assert.equal(c.shadowRoot.querySelector('.entity-notes-delete').disabled,true);
    textarea.value='new draft';
    await c.saveNote();await c.deleteNote();assert.equal(calls,1);
    finish({ok:true,json:async()=>({note:'original',rendered_note:'original',updated_at:123})});
    await pending;
    assert.equal(textarea.value,'new draft');assert.equal(c.isEditing,true);
    assert.equal(c.writePending,false);
    assert.equal(c.shadowRoot.querySelector('.entity-notes-save').disabled,false);
    assert.equal(c.shadowRoot.querySelector('.entity-notes-delete').disabled,false);
    c.authenticatedFetch=async()=>({ok:true,json:async()=>({note:'new draft',rendered_note:'new draft',updated_at:124})});
    await c.saveNote();assert.equal(c.initialState,'new draft');
    console.log('PASS: pending '+firstAction+' blocks overlapping writes and preserves newer draft');
}
for (const action of ['saveNote','deleteNote']) {
    for (const networkFailure of [false,true]) {
        c=card();ctx.window.entityNotes.confirmDelete=false;c.initialState='saved';
        c.shadowRoot.querySelector('.entity-notes-textarea').value='draft';
        c.authenticatedFetch=async()=>{if(networkFailure)throw Error('offline');return {ok:false,status:500,json:async()=>({error:'disk full'})};};
        await c[action]();assert.equal(c.writePending,false);
        assert.equal(c.shadowRoot.querySelector('.entity-notes-save').disabled,false);
        assert.equal(c.shadowRoot.querySelector('.entity-notes-delete').disabled,false);
        assert.equal(c.shadowRoot.querySelector('.entity-notes-textarea').value,'draft');
        assert.equal(c.initialState,'saved');
    }
    console.log('PASS: '+action+' failures unlock controls and preserve draft');
}

// On the device page (context=device-page) the card hides unless a note exists.
function pageCard(){const c=card();c.style={};c.parentNode={lastElementChild:null,appendChild(x){this.lastElementChild=x;}};c.setAttribute=()=>{};const getAttribute=c.getAttribute.bind(c);c.getAttribute=n=>n==='context'?'device-page':getAttribute(n);return c;}
c=pageCard();c.render();c.updateDevicePageVisibility();
assert.equal(c.parentNode.lastElementChild,c);
assert.equal(c.style.display,'none');
assert.equal(c.shadowRoot.querySelector('.entity-notes-container').style.display,'none');
console.log('PASS: device page card starts parked before the note loads');
c=pageCard();c.updateDevicePageVisibility();c.noteLoaded=false;c.authenticatedFetch=async()=>({ok:true,json:async()=>({note:'Hello',rendered_note:'Hello',updated_at:1})});
await c.loadNote();
assert.equal(c.style.display,'');
console.log('PASS: device page card shows once a note exists');
c=pageCard();c.noteLoaded=false;c.authenticatedFetch=async()=>({ok:true,json:async()=>({note:'',rendered_note:''})});
await c.loadNote();
assert.equal(c.parentNode.lastElementChild,c);
assert.equal(c.style.display,'none');
assert.equal(c.shadowRoot.querySelector('.entity-notes-container').style.display,'none');
console.log('PASS: device page card stays parked for devices without notes');
c=pageCard();c.noteLoaded=false;c.authenticatedFetch=async()=>{throw Error('offline');};
await c.loadNote();
assert.equal(c.style.display,'');
console.log('PASS: failed loads keep the retry visible on the device page');
c=card();c.noteLoaded=false;c.authenticatedFetch=async()=>({ok:true,json:async()=>({note:'',rendered_note:''})});
await c.loadNote();
assert.equal(c.style,undefined);
console.log('PASS: entity and dialog cards are never hidden');
c=pageCard();c.noteLoaded=true;c.hasExistingNote=true;c.renderedNote='Old';
ctx.window.entityNotes.confirmDelete=false;
c.authenticatedFetch=async()=>({ok:true});
await c.deleteNote();
assert.equal(c.hasExistingNote,false);
assert.equal(c.parentNode.lastElementChild,c);
assert.equal(c.style.display,'none');
assert.equal(c.shadowRoot.querySelector('.entity-notes-container').style.display,'none');
console.log('PASS: deleting the note parks the device page card again');
// Reparenting re-fires connectedCallback; that must not re-render and wipe
// the loaded note.
c=pageCard();let renders=0;const origRender=c.render.bind(c);c.render=()=>{renders++;origRender();};c.connectedCallback();c.connectedCallback();
assert.equal(renders,1);
console.log('PASS: reparenting the device page card keeps the rendered note');
// Saves and deletes broadcast a change event so other cards can refresh.
c=card();ctx.window._events=[];c.authenticatedFetch=async()=>({ok:true,json:async()=>({note:'saved note',rendered_note:'saved note',updated_at:5})});c.shadowRoot.querySelector('.entity-notes-textarea').value='saved note';await c.saveNote();
assert.equal(ctx.window._events.length,1);
assert.equal(ctx.window._events[0].type,'entity-notes-changed');
assert.equal(ctx.window._events[0].detail.id,'sensor.test');
console.log('PASS: saving a note broadcasts a change event');
c=card();ctx.window._events=[];ctx.window.entityNotes.confirmDelete=false;c.authenticatedFetch=async()=>({ok:true});
await c.deleteNote();
assert.equal(ctx.window._events.length,1);
assert.equal(ctx.window._events[0].type,'entity-notes-changed');
console.log('PASS: deleting a note broadcasts a change event');

// --- Device page injection ---
const dpSource=fs.readFileSync('custom_components/entity_notes/entity-notes.js','utf8');
const dpSlice=dpSource.slice(0,dpSource.indexOf('function setupDialogObserver'))+'\nglobalThis.DevicePage={findDevicePage,findDevicePageAnchor,injectNotesIntoDevicePage,watchDevicePage};';
const ctx2={console,window:{location:{origin:'https://ha.local'},entityNotes:{debug:false,maxNoteLength:200,enableDeviceNotes:true,showNoteOnDevicePage:true,translations:{}}},
 document:{querySelector:selector=>selector==='home-assistant'?ctx2.ha:null,createElement:tag=>({tagName:tag.toUpperCase(),attributes:{},setAttribute(k,v){this.attributes[k]=v;},removed:false,remove(){this.removed=true;},loadNote(){}})},
 customElements:{get:()=>null,define:()=>{}},HTMLElement:class{attachShadow(){this.shadowRoot={}}},setTimeout:()=>0,Event:class{},alert:()=>{},
 MutationObserver:class{constructor(callback){this.callback=callback;this.observed=null;}observe(root){this.observed=root;}}};
vm.createContext(ctx2);vm.runInContext(dpSlice,ctx2);
const DP=ctx2.DevicePage;
// A connected custom element gets its lifecycle callbacks synchronously when
// moved. Model the device page's initial parking and restoration after load.
{
    ctx.findDevicePageAnchor = DP.findDevicePageAnchor;
    const deviceCard = pageCard();
    const parent = deviceCard.parentNode;
    const info = {parentElement: parent};
    deviceCard._entityNotesPage = {querySelector: selector => selector === 'ha-device-info-card' ? info : null};
    deviceCard.getAttribute = name => ({context:'device-page', type:'device', 'device-id':'device1'})[name] || null;
    let moves = 0;
    parent.appendChild = node => {
        parent.lastElementChild = node;
        node.nextSibling = null;
        node.disconnectedCallback();
        node.connectedCallback();
    };
    parent.insertBefore = (node, before) => {
        assert.equal(++moves, 1, 'restoration re-entered insertBefore');
        assert.equal(before, info);
        parent.lastElementChild = info;
        node.nextSibling = info;
        node.disconnectedCallback();
        node.connectedCallback();
    };
    deviceCard.connectedCallback();
    assert.equal(deviceCard.style.display, 'none');
    deviceCard.authenticatedFetch = async () => ({ok:true, json:async () => ({note:'Kitchen'})});
    await deviceCard.loadNote();
    assert.equal(moves, 1);
    assert.equal(deviceCard.nextSibling, info);
    assert.equal(deviceCard.style.display, '');
    assert.equal(deviceCard.shadowRoot.querySelector('.entity-notes-view').innerHTML, 'Kitchen');
    deviceCard.disconnectedCallback();
    delete ctx.findDevicePageAnchor;
}
console.log('PASS: restoring the positioned device card reconnects once and preserves the note');
// More Info dialogs are reused; an excluded entity must remove the old card,
// and an ordinary entity must regain its editor after switching back.
const content={card:null,querySelector(s){return s==='entity-notes-card'?this.card:null;},appendChild(el){this.card=el;}};
const dialog={entityId:'sensor.normal',shadowRoot:{querySelector:s=>s==='.dialog__body'?content:null}};
let noteLoads=0;
const oldCreate=ctx2.document.createElement,oldTimer=ctx2.setTimeout;
ctx2.document.createElement=tag=>({attributes:{},setAttribute(k,v){this.attributes[k]=v;},loadNote(){noteLoads++;},remove(){this.removed=true;if(content.card===this)content.card=null;}});
ctx2.setTimeout=fn=>fn();
ctx2.window.entityNotes.excludedEntities=['camera.front_door'];
ctx2.window.entityNotes.excludedEntityPatterns=[];
ctx2.injectNotesIntoDialog(dialog);
assert.equal(content.card.attributes['entity-id'],'sensor.normal');
assert.equal(noteLoads,1);
const originalCard=content.card;
dialog.entityId='camera.front_door';
ctx2.injectNotesIntoDialog(dialog);
ctx2.injectNotesIntoDialog(dialog);
assert.equal(originalCard.removed,true);
assert.equal(content.card,null);
assert.equal(noteLoads,1);
assert.equal(dialog._entityNotesInjectedFor,'camera.front_door');
dialog.entityId='sensor.normal';
ctx2.injectNotesIntoDialog(dialog);
assert.equal(content.card.attributes['entity-id'],'sensor.normal');
assert.equal(noteLoads,2);
// Pattern exclusions use complete entity IDs, not substrings or friendly names.
ctx2.window.entityNotes.excludedEntities=[];
ctx2.window.entityNotes.excludedEntityPatterns=['camera.*','sensor.?_ble','light.kitchen'];
for(const [id,excluded] of [
 ['camera.front_door',true],['camera.front_door_extra',true],
 ['sensor.a_ble',true],['sensor.ab_ble',false],
 ['light.kitchen',true],['light.kitchen_ceiling',false],
 ['switch.camera.front_door',false],['sensor.normal',false]
]){
 dialog.entityId=id;
 ctx2.injectNotesIntoDialog(dialog);
 assert.equal(content.card===null,excluded,`pattern exclusion for ${id}`);
}
ctx2.document.createElement=oldCreate;ctx2.setTimeout=oldTimer;
console.log('PASS: exact and wildcard exclusions hide only matching entity IDs; reused dialogs recover');
function fakeDevicePage(deviceId,withInfoCard=true){
 const shadow={staleCard:null,columns:null,infoCard:withInfoCard?{parentElement:{inserts:[],insertBefore(node,before){this.inserts.push({node,before});}}}:null,
  querySelector(sel){
   if(sel==='ha-device-info-card')return shadow.infoCard;
   if(sel==='entity-notes-card'||sel==='entity-notes-card[type="device"]')return shadow.staleCard;
   if(sel==='.column, .columns, .content')return shadow.columns;
   return null;}};
 shadow.querySelectorAll=()=>shadow.staleCard?[shadow.staleCard]:[];
 return {deviceId,shadowRoot:shadow};
}
// Injects above the device info card with the device id and device type.
let page=fakeDevicePage('device1');ctx2.window.entityNotes.showNoteOnDevicePage=true;ctx2.window.entityNotes.enableDeviceNotes=true;
DP.injectNotesIntoDevicePage(page);
assert.equal(page.shadowRoot.infoCard.parentElement.inserts.length,1);
assert.equal(page.shadowRoot.infoCard.parentElement.inserts[0].node.attributes['device-id'],'device1');
assert.equal(page.shadowRoot.infoCard.parentElement.inserts[0].node.attributes['type'],'device');
assert.equal(page.shadowRoot.infoCard.parentElement.inserts[0].node.attributes['context'],'device-page');
assert.equal(page._entityNotesPageInjectedFor,'device1');
console.log('PASS: device page injection inserts card above info card');
// Same device id with the card still present: no duplicate card.
page.shadowRoot.staleCard=page.shadowRoot.infoCard.parentElement.inserts[0].node;
DP.injectNotesIntoDevicePage(page);
assert.equal(page.shadowRoot.infoCard.parentElement.inserts.length,1);
console.log('PASS: device page injection is keyed to the device id');
// Reused page element for another device: stale card removed, new id injected.
const firstCard=page.shadowRoot.infoCard.parentElement.inserts[0].node;
page.shadowRoot.staleCard=firstCard;page.deviceId='device2';
DP.injectNotesIntoDevicePage(page);
assert.equal(firstCard.removed,true);
assert.equal(page.shadowRoot.infoCard.parentElement.inserts.length,2);
assert.equal(page.shadowRoot.infoCard.parentElement.inserts[1].node.attributes['device-id'],'device2');
assert.equal(page._entityNotesPageInjectedFor,'device2');
console.log('PASS: device switch replaces the stale card with the new device id');
// Display toggles disable injection entirely.
for (const disabled of ['showNoteOnDevicePage','enableDeviceNotes']) {
 ctx2.window.entityNotes[disabled]=false;
 page=fakeDevicePage('device1');
 DP.injectNotesIntoDevicePage(page);
 assert.equal(page.shadowRoot.infoCard.parentElement.inserts.length,0);
 assert.equal(page._entityNotesPageInjectedFor,undefined);
 ctx2.window.entityNotes[disabled]=true;
}
console.log('PASS: device page injection honours both display toggles');
// Unrecognised layout gives up gracefully after repeated attempts.
page=fakeDevicePage('device1',false);
for(let i=0;i<12;i++)DP.injectNotesIntoDevicePage(page);
assert.equal(page._entityNotesPageUnsupported,true);
assert.equal(page._entityNotesPageInjectedFor,undefined);
page.deviceId='device3';
DP.injectNotesIntoDevicePage(page);
assert.equal(page._entityNotesPageInjectedFor,undefined);
console.log('PASS: unrecognised device page layout stops retrying without errors');
// A page whose device ID is not assigned yet must not be parked as "done".
page=fakeDevicePage(undefined);
DP.injectNotesIntoDevicePage(page);
assert.equal(page._entityNotesPageAttempts,1);
assert.equal(page._entityNotesPageInjectedFor,undefined);
page.deviceId='device6';
DP.injectNotesIntoDevicePage(page);
assert.equal(page.shadowRoot.infoCard.parentElement.inserts.length,1);
assert.equal(page._entityNotesPageInjectedFor,'device6');
console.log('PASS: device page injection retries until the device id is ready');
// A card wiped by an HA re-render is restored without duplicating.
page=fakeDevicePage('device7');
DP.injectNotesIntoDevicePage(page);
page.shadowRoot.staleCard=null;
page._entityNotesPageWatcher=true;
DP.watchDevicePage(page);
assert.equal(page.shadowRoot.infoCard.parentElement.inserts.length,2);
page.shadowRoot.staleCard=page.shadowRoot.infoCard.parentElement.inserts[1].node;
DP.watchDevicePage(page);
assert.equal(page.shadowRoot.infoCard.parentElement.inserts.length,2);
console.log('PASS: a wiped device page card is restored without duplicates');
// Page lookup finds the element directly under the main layout shadow root.
page=fakeDevicePage('device1');
ctx2.ha={shadowRoot:{querySelector:selector=>selector==='home-assistant-main'?ctx2.main:null}};
ctx2.main={shadowRoot:{querySelector:selector=>selector==='ha-config-device-page'?page:null}};
assert.equal(DP.findDevicePage(),page);
ctx2.window.entityNotes.showNoteOnDevicePage=false;
assert.equal(DP.findDevicePage(),null);
ctx2.window.entityNotes.showNoteOnDevicePage=true;
// Older layouts without home-assistant-main fall back to the root shadow.
ctx2.main=null;
ctx2.ha.shadowRoot.querySelector=selector=>selector==='ha-config-device-page'?page:null;
assert.equal(DP.findDevicePage(),page);
ctx2.ha.shadowRoot.querySelector=()=>null;
assert.equal(DP.findDevicePage(),null);
console.log('PASS: device page lookup finds direct and nested page elements');
// The per-page watcher re-injects when the device changes.
page=fakeDevicePage('device1');
let observerCallback;const realObserver=ctx2.MutationObserver;
ctx2.MutationObserver=class{constructor(cb){observerCallback=cb;}observe(){}};
DP.watchDevicePage(page);
ctx2.MutationObserver=realObserver;
assert.equal(page.shadowRoot.infoCard.parentElement.inserts.length,1);
page.deviceId='device4';
observerCallback();
assert.equal(page.shadowRoot.infoCard.parentElement.inserts.length,2);
assert.equal(page.shadowRoot.infoCard.parentElement.inserts[1].node.attributes['device-id'],'device4');
console.log('PASS: device page watcher re-injects when the element is reused');
// A page whose content renders late still gets the card from retry attempts.
page=fakeDevicePage('device5',false);
ctx2.MutationObserver=class{constructor(cb){observerCallback=cb;}observe(){}};
DP.watchDevicePage(page);
ctx2.MutationObserver=realObserver;
assert.equal(page._entityNotesPageInjectedFor,undefined);
page.shadowRoot.infoCard={parentElement:{inserts:[],insertBefore(node,before){this.inserts.push({node,before});}}};
observerCallback();
assert.equal(page.shadowRoot.infoCard.parentElement.inserts.length,1);
assert.equal(page.shadowRoot.infoCard.parentElement.inserts[0].node.attributes['device-id'],'device5');
console.log('PASS: device page card injects once content renders late');
// Pages that render into the light DOM (no shadow root) are supported too.
function fakeLightPage(deviceId,withInfoCard=true){
 const p={deviceId,staleCard:null,
  querySelector(sel){
   if(sel==='ha-device-info-card')return p.infoCard;
   if(sel==='entity-notes-card'||sel==='entity-notes-card[type="device"]')return p.staleCard;
   if(sel==='.column, .columns, .content')return null;
   return null;},
  infoCard:withInfoCard?{parentElement:{inserts:[],insertBefore(node,before){this.inserts.push({node,before});}}}:null};
 p.querySelectorAll=()=>p.staleCard?[p.staleCard]:[];
 return p;
}
page=fakeLightPage('deviceL');
DP.injectNotesIntoDevicePage(page);
assert.equal(page.infoCard.parentElement.inserts.length,1);
assert.equal(page.infoCard.parentElement.inserts[0].node.attributes['device-id'],'deviceL');
page.deviceId='deviceM';
DP.injectNotesIntoDevicePage(page);
assert.equal(page.infoCard.parentElement.inserts.length,2);
assert.equal(page.infoCard.parentElement.inserts[1].node.attributes['device-id'],'deviceM');
console.log('PASS: light-DOM device pages get the card and switch devices');
// The watcher observes a light-DOM page element when no shadow root exists.
page=fakeLightPage('deviceN');
ctx2.MutationObserver=class{constructor(cb){observerCallback=cb;}observe(root){this.rootObserved=root;}};
DP.watchDevicePage(page);
assert.equal(page.infoCard.parentElement.inserts.length,1);
page.deviceId='deviceO';
observerCallback();
assert.equal(page.infoCard.parentElement.inserts.length,2);
assert.equal(page.infoCard.parentElement.inserts[1].node.attributes['device-id'],'deviceO');
ctx2.MutationObserver=realObserver;
console.log('PASS: watcher observes light-DOM pages and follows device changes');

// Device-type notes are independently enabled and each kind gets one card.
ctx2.window.entityNotes.enableDeviceTypeNotes=true;
ctx2.window.entityNotes.enableDeviceNotes=true;
page=fakeDevicePage('shared-device');
DP.injectNotesIntoDevicePage(page);
assert.deepEqual(page.shadowRoot.infoCard.parentElement.inserts.map(x=>x.node.attributes.type), ['device','device_type']);
// Losing one section during an HA re-render must preserve the other editor.
const surviving=page.shadowRoot.infoCard.parentElement.inserts[0].node;
page.shadowRoot.staleCard=surviving;
DP.injectNotesIntoDevicePage(page);
assert.equal(surviving.removed,false);
assert.equal(page.shadowRoot.infoCard.parentElement.inserts.length,3);
assert.equal(page.shadowRoot.infoCard.parentElement.inserts[2].node.attributes.type,'device_type');
ctx2.window.entityNotes.enableDeviceNotes=false;
page=fakeDevicePage('shared-only');DP.injectNotesIntoDevicePage(page);
assert.equal(page.shadowRoot.infoCard.parentElement.inserts.length,1);
assert.equal(page.shadowRoot.infoCard.parentElement.inserts[0].node.attributes.type,'device_type');
ctx2.window.entityNotes.showNoteOnDevicePage=false;
page=fakeDevicePage('hidden');DP.injectNotesIntoDevicePage(page);
assert.equal(page.shadowRoot.infoCard.parentElement.inserts.length,0);
console.log('PASS: device-type cards are independently enabled and obey page visibility');

ctx.window.entityNotes.enableDeviceTypeNotes=true;
// Shared notes must not change the individual card's empty/load/save/delete lifecycle.
for (const type of ['device', 'device_type']) {
 c=pageCard();c.getAttribute=n=>n==='type'?type:n==='device-id'?'device1':n==='context'?'device-page':null;
 c.authenticatedFetch=async()=>({ok:true,json:async()=>({note:'',rendered_note:''})});
 await c.loadNote();assert.equal(c.style.display,type==='device'?'none':'');
 c.shadowRoot.querySelector('.entity-notes-textarea').value='New note';
 c.authenticatedFetch=async()=>({ok:true,json:async()=>({note:'New note',rendered_note:'New note'})});
 await c.saveNote();assert.equal(c.style.display,'');
 await c.deleteNote();assert.equal(c.style.display,type==='device'?'none':'');
 c.authenticatedFetch=async()=>({ok:false,status:500});
 await c.loadNote();assert.equal(c.style.display,'');
}
console.log('PASS: shared notes keep empty individual cards hidden, saved notes visible and failed loads retryable');
c=card();c.getAttribute=n=>n==='type'?'device_type':n==='device-id'?'device1':n==='context'?'device-page':null;
c.updateNoteHeading();
assert.equal(c.shadowRoot.querySelector('.entity-notes-title').textContent,'device_type_notes');
c.authenticatedFetch=async url=>{assert.equal(url,'/api/device_type_notes/device1');return {ok:true,json:async()=>({note:'Shared',type_key:'["acme","switch"]',manufacturer:'<b>Acme</b>',model:'Switch',device_count:30})}};
await c.loadNote();assert.equal(c.typeKey,'["acme","switch"]');assert.equal(c.initialState,'Shared');
let sharedUrl;
c.authenticatedFetch=async url=>{sharedUrl=url;return {ok:true,json:async()=>({note:'Shared'})}};
await c.saveNote();assert(sharedUrl.includes('type_key='+encodeURIComponent('["acme","switch"]')));
await c.deleteNote();assert(sharedUrl.includes('type_key='+encodeURIComponent('["acme","switch"]')));
assert.equal(c.shadowRoot.querySelector('.entity-notes-container').style.display,'');
console.log('PASS: shared editor uses dedicated API and pins writes to the loaded device type');

c=card();c.getAttribute=n=>n==='type'?'device_type':n==='device-id'?'unknown':null;
c.authenticatedFetch=async()=>({ok:true,json:async()=>({supported:false})});
await c.loadNote();assert.equal(c.noteLoaded,false);assert.equal(c.loadFailed,false);
assert.equal(c.shadowRoot.querySelector('.entity-notes-save').disabled,true);
assert.equal(c.shadowRoot.querySelector('.entity-notes-edit-note').disabled,true);
assert.equal(c.shadowRoot.querySelector('.entity-notes-shared-info').textContent,'device_type_unavailable');
console.log('PASS: missing manufacturer/model disables writes and explains unavailability');

// Refresh a matching shared card, including when another device's editor saved it.
let listener,removed;
ctx.window.addEventListener=(name,fn)=>{listener=fn;};
ctx.window.removeEventListener=(name,fn)=>{removed=fn;};
c=card();c._entityNotesRendered=true;c.getAttribute=n=>n==='type'?'device_type':n==='device-id'?'device2':null;
c.initialState='Shared';c.shadowRoot.querySelector('.entity-notes-textarea').value='Shared';c.typeKey='shared-key';
c.connectedCallback();let loads=0;c.loadNote=()=>{loads++;};
listener({detail:{type:'device_type',id:'device1',typeKey:'shared-key'}});assert.equal(loads,1);
listener({detail:{type:'device_type',id:'device1',typeKey:'different-key'}});assert.equal(loads,1);
c.shadowRoot.querySelector('.entity-notes-textarea').value='Unsaved draft';
listener({detail:{type:'device_type',id:'device1',typeKey:'shared-key'}});assert.equal(loads,1);
c.disconnectedCallback();assert.equal(removed,listener);
console.log('PASS: shared changes refresh matching cards without replacing drafts; listeners removed on disconnect');
})().catch(e=>{console.error(e);process.exitCode=1});
