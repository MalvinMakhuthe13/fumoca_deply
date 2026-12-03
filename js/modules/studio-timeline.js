/**
 * FUMOCA Camera Director
 * Camera view authoring, keyframe timeline, selection, thumbnails and playback UI.
 */
const FumocaStudio = (() => {
  let _raf = null;
  let _timer = null;
  let _record = null;
  let _timeline = null;
  let _ctx = null;
  let _drag = null;
  let _draftTime = null;
  let _thumbs = new Map();
  let _thumbJobs = new Set();
  let _listeners = [];

  const $ = id => document.getElementById(id);
  const states = () => window.Fumoca4D?.getStates?.() || [];
  const selectedIndex = () => window.Fumoca4D?.getSelectedIndex?.() ?? -1;
  const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({
    '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'
  }[ch]));
  const status = message => { const el=$('directorStatus'); if(el) el.textContent=message; };
  const transferStatus = message => { const el=$('directorTransferStatus'); if(el) el.textContent=message; };
  const timeLabel = value => {
    const s=Math.max(0,Number(value)||0), mm=Math.floor(s/60), ss=Math.floor(s%60);
    return String(mm).padStart(2,'0')+':'+String(ss).padStart(2,'0');
  };

  async function init() {
    _record=window._fumocaCurrentRecord;
    _timeline=$('directorTimelineCanvas');
    _ctx=_timeline?.getContext('2d') || null;
    if(!_timeline) return false;
    _bindControls();
    _bindEvents();
    renderDirector();
    _timer=setInterval(()=>{_renderTimeline();_syncTransport();},220);
    return true;
  }

  function destroy() {
    if(_timer) clearInterval(_timer);
    if(_raf) cancelAnimationFrame(_raf);
    for(const [name,fn] of _listeners) window.removeEventListener(name,fn);
    _listeners=[];
  }

  function _listen(name,fn) { window.addEventListener(name,fn); _listeners.push([name,fn]); }

  function _togglePlayback() {
    const playing=window.Fumoca4D?.isActive?.();
    if(playing) {
      window.Fumoca4D.toggle4D();
      status('Playback paused · camera controls restored');
    } else {
      const ok=window.Fumoca4D?.toggle4D?.();
      status(ok?'Playing camera path…':'Add at least two valid camera views to play.');
    }
    renderDirector();
  }

  function _toggleGuides() {
    const api=window.Fumoca4D;
    const visible=api?.areCameraGizmosVisible?.() ?? true;
    api?.setCameraGizmosVisible?.(!visible);
    status(!visible?'Camera guides visible':'Camera guides hidden · saved views are preserved');
    renderDirector();
  }

  function _stepCamera(direction) {
    const all=states();
    if(!all.length) return;
    const current=selectedIndex();
    const next=(Math.max(0,current)+direction+all.length)%all.length;
    window.Fumoca4D?.selectKeyframe?.(next,{fly:true,source:'viewport-transport'});
    renderDirector();
  }

  function _bindEvents() {
    const refresh=()=>renderDirector();
    ['fumoca:4dReady','fumoca:4dKeyframeSaved','fumoca:4dKeyframeRemoved',
     'fumoca:4dKeyframesChanged','fumoca:4dCameraSelected','fumoca:4dFlyToComplete',
     'fumoca:4dPlaybackStarted','fumoca:4dPlaybackStopped','fumoca:4dPlaybackComplete',
     'fumoca:hotspotMarkerVisibilityChanged'].forEach(name=>_listen(name,refresh));
    _listen('fumoca:4dPlaybackTick',event=>{
      const playhead=$('directorDuration');
      if(playhead) playhead.textContent=timeLabel(event.detail?.time||0);
      _renderTimeline();
    });
    _listen('fumoca:4dCloudSyncPending',event=>{
      status('Camera views are saved locally; cloud sync will retry automatically. '+(event.detail?.message||''));
    });
    _listen('fumoca:4dCloudSynced',()=>{
      status('Camera views saved and synced to your FUMOCA account.');
    });
    _listen('fumoca:4dSceneUnavailable',event=>{
      status(event.detail?.message || 'Camera views could not be attached to this scene. Reload the scene and try again.');
    });
  }

  function _bindControls() {
    $('directorAddView')?.addEventListener('click',addKeyframeFromCurrentView);
    $('directorOverlayAdd')?.addEventListener('click',addKeyframeFromCurrentView);
    $('directorPrevView')?.addEventListener('click',()=>_stepCamera(-1));
    $('directorNextView')?.addEventListener('click',()=>_stepCamera(1));
    $('directorOverlayPlay')?.addEventListener('click',()=>_togglePlayback());
    $('directorOverlayGuides')?.addEventListener('click',()=>_toggleGuides());
    $('directorPlay')?.addEventListener('click',()=>_togglePlayback());
    $('directorToggleGuides')?.addEventListener('click',()=>_toggleGuides());
    $('directorToggleMarkers')?.addEventListener('click',()=>{
      const api=window.FumocaHotspotPro;
      if(!api?.setMarkersVisible) {
        status('Scene marker controls are still loading. Try again in a moment.');
        return;
      }
      const visible=api.setMarkersVisible(!api.areMarkersVisible());
      status(visible?'Scene markers visible':'Scene markers hidden · saved anchors are preserved');
      renderDirector();
    });
    $('directorExport')?.addEventListener('click',exportPath);
    $('directorImport')?.addEventListener('click',()=>$('directorImportFile')?.click());
    $('directorImportFile')?.addEventListener('change',importPath);
    $('directorUpdateView')?.addEventListener('click',async()=>{
      const i=selectedIndex();
      if(i<0) return;
      try {
        await window.Fumoca4D.updateSelectedViewFromCurrent(i);
        _thumbs.delete(states()[i]?.id || String(i));
        status('Selected camera view updated from the current viewport.');
        renderDirector();
      } catch(error) { status('Could not update view: '+(error.message||error)); }
    });
    $('directorCameraList')?.addEventListener('click',_onCameraListClick);
    $('directorInspector')?.addEventListener('click',_onInspectorClick);
    $('directorTimelineCanvas')?.addEventListener('pointerdown',_onTimelineDown);
    $('directorTimelineCanvas')?.addEventListener('pointermove',_onTimelineMove);
    $('directorTimelineCanvas')?.addEventListener('pointerup',_onTimelineUp);
    $('directorTimelineCanvas')?.addEventListener('pointercancel',_onTimelineCancel);
  }

  async function addKeyframeFromCurrentView() {
    const label=prompt('Name this camera view',`Camera view ${states().length+1}`);
    if(label===null) return;
    try {
      const keyframe=await window.Fumoca4D?.captureKeyframe(label);
      if(!keyframe) throw new Error('The camera view was not saved. Check that a scene and Studio camera are loaded.');
      _thumbs.delete(keyframe.id);
      status('Saved camera view · '+keyframe.step_label);
      renderDirector();
      const clip=$('timelineKeyframeClip');
      if(clip) clip.textContent=states().length+' camera view(s)';
    } catch(error) {
      console.error('[Camera Director] Capture failed:',error);
      status('Could not add camera view: '+(error.message||String(error)));
    }
  }

  async function autoGenerateMotionSteps() {
    const record=window._fumocaCurrentRecord;
    if(!record && !window.S?.alive) { status('Load a scene before generating camera steps.'); return; }
    const btn=$('v60AutoGenBtn');
    if(btn) { btn.disabled=true; btn.textContent='Generating…'; }
    try {
      const result=await window.Fumoca4D?.autoGenerateFromVideo(record);
      if(!result) throw new Error('Motion tracking is unavailable or no camera steps were generated.');
      _thumbs.clear();
      status('Generated '+(result.steps?.length||0)+' camera views from the video.');
      renderDirector();
    } catch(error) { status('Auto-generate failed: '+(error.message||String(error))); }
    finally { if(btn) { btn.disabled=false; btn.textContent='✦ AI Generate from video'; } }
  }

  async function exportPath() {
    try {
      const json=await window.Fumoca4D?.exportSidecar?.();
      if(!json) throw new Error('No camera path is available for export.');
      const blob=new Blob([json],{type:'application/json'});
      const url=URL.createObjectURL(blob);
      const link=document.createElement('a');
      link.href=url; link.download='fumoca-camera-path.json'; link.click();
      setTimeout(()=>URL.revokeObjectURL(url),1000);
      transferStatus('Camera path exported as fumoca-camera-path.json');
    } catch(error) { transferStatus(error.message||String(error)); }
  }

  async function importPath(event) {
    const file=event.target.files?.[0];
    event.target.value='';
    if(!file) return;
    try {
      const count=await window.Fumoca4D?.importSidecar?.(await file.text());
      _thumbs.clear();
      transferStatus('Imported '+count+' camera views into this scene.');
      renderDirector();
    } catch(error) { transferStatus('Import failed: '+(error.message||String(error))); }
  }

  function _onCameraListClick(event) {
    const button=event.target.closest('button[data-action]');
    const card=event.target.closest('[data-kf-card]');
    if(!card) return;
    const index=Number(card.dataset.index);
    if(!Number.isInteger(index)) return;
    const action=button?.dataset.action || 'select';
    const api=window.Fumoca4D;
    if(action==='select') {
      api?.selectKeyframe(index,{source:'director'});
      renderDirector();
    } else if(action==='fly') {
      api?.selectKeyframe(index,{source:'director'});
      api?.flyToKeyframe(index);
      status('Flying to '+(states()[index]?.step_label||'camera view')+'…');
    } else if(action==='rename') {
      const old=states()[index]?.step_label||'Camera view';
      const label=prompt('Rename camera view',old);
      if(label===null) return;
      api?.renameKeyframe(index,label).then(()=>{status('Camera view renamed.');renderDirector();})
        .catch(error=>status(error.message||String(error)));
    } else if(action==='duplicate') {
      api?.duplicateKeyframe(index).then(()=>{status('Camera view duplicated.');renderDirector();})
        .catch(error=>status(error.message||String(error)));
    } else if(action==='delete') {
      const item=states()[index];
      if(!item || !confirm('Remove “'+(item.step_label||'Camera view')+'”? This only removes the camera keyframe, not the 3D scene or its anchors.')) return;
      api?.removeKeyframe(index).then(()=>{_thumbs.delete(item.id||String(index));status('Camera view removed.');renderDirector();})
        .catch(error=>status('Could not remove camera view: '+(error.message||String(error))));
    }
  }

  async function _onInspectorClick(event) {
    if(event.target.id!=='directorSaveSettings') return;
    const index=selectedIndex(), item=states()[index];
    if(index<0||!item) return;
    const name=$('directorViewName')?.value?.trim();
    const time=Number($('directorViewTime')?.value);
    const duration=Number($('directorFlyDuration')?.value);
    const easing=$('directorEasing')?.value||'ease-in-out';
    const poseValues=['directorPosX','directorPosY','directorPosZ','directorTargetX','directorTargetY','directorTargetZ','directorFov'].map(id=>Number($(id)?.value));
    if(!name) { status('Enter a name for this camera view.'); return; }
    if(!Number.isFinite(time)||time<0||!Number.isFinite(duration)||duration<0.1||duration>30 ||
       poseValues.some(value=>!Number.isFinite(value)) || poseValues[6]<10 || poseValues[6]>120) {
      status('Check the timeline, fly duration and camera pose values. FOV must be 10–120 degrees.'); return;
    }
    try {
      await window.Fumoca4D.updateKeyframe(index,{
        step_label:name,time_offset:time,transition_duration:duration,easing,
        camera_state:{
          ...item.camera_state,
          position:poseValues.slice(0,3),
          target:poseValues.slice(3,6),
          fov:poseValues[6],
        },
      });
      _thumbs.delete(item.id || String(index));
      status('Camera view settings saved.');
      renderDirector();
    } catch(error) { status('Could not save settings: '+(error.message||String(error))); }
  }

  function _renderCards() {
    const list=$('directorCameraList');
    if(!list) return;
    const all=states(), selected=selectedIndex();
    const count=$('directorCount');
    if(count) count.textContent=all.length+' VIEW'+(all.length===1?'':'S');
    if(!all.length) {
      list.innerHTML='<div class="director-empty">No camera views yet.<br>Frame your scene and choose Add camera view.</div>';
      return;
    }
    list.innerHTML=all.map((item,index)=>{
      const id=esc(item.id||index);
      const image=_thumbs.get(item.id||String(index));
      const title=esc(item.step_label||'Camera view '+(index+1));
      return `
        <article class="director-card ${index===selected?'selected':''}" data-kf-card data-index="${index}" data-id="${id}">
          <img class="director-thumb" src="${image||'data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs='}" alt="Camera view ${index+1}" ${image?'':'style="opacity:.45"'} />
          <div class="director-card-main">
            <div class="director-card-title" title="${title}">${String(index+1).padStart(2,'0')} · ${title}</div>
            <div class="director-card-meta">TIME ${timeLabel(item.time_offset)} · FLY ${(Number(item.transition_duration)||1.05).toFixed(1)}s</div>
            <div class="director-card-actions">
              <button class="ac-btn" data-action="select" type="button">${index===selected?'Selected':'Select'}</button>
              <button class="ac-btn lime" data-action="fly" type="button">Fly to</button>
              <button class="ac-btn" data-action="rename" type="button" title="Rename">Rename</button>
              <button class="ac-btn" data-action="duplicate" type="button" title="Duplicate">Copy</button>
              <button class="ac-btn" data-action="delete" type="button" title="Remove camera view" style="color:#ff8299">×</button>
            </div>
          </div>
        </article>`;
    }).join('');
    _loadThumbnails(all);
  }

  async function _loadThumbnails(all) {
    for(let i=0;i<all.length;i++) {
      const id=all[i].id||String(i);
      if(_thumbs.has(id)||_thumbJobs.has(id)) continue;
      _thumbJobs.add(id);
      let image=null;
      try {
        image=await window.Fumoca4D?.captureKeyframeThumbnail?.(i);
        _thumbs.set(id,image||null);
      } catch(_) { _thumbs.set(id,null); }
      finally { _thumbJobs.delete(id); }
      if(image) _renderCards();
    }
  }

  function _renderInspector() {
    const panel=$('directorInspector');
    if(!panel) return;
    const index=selectedIndex(), item=states()[index];
    const update=$('directorUpdateView');
    if(update) update.disabled=!item;
    if(!item) {
      panel.innerHTML='<div style="font-size:10px;letter-spacing:.1em;color:#9ba5ad;font-weight:800;margin-bottom:8px">VIEW SETTINGS</div><div class="director-empty">Select a camera view to edit its name, timing and transition.</div>';
      return;
    }
    panel.innerHTML=`
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px">
        <div style="font-size:10px;letter-spacing:.1em;color:#9ba5ad;font-weight:800">VIEW SETTINGS</div>
        <span class="director-pill">VIEW ${String(index+1).padStart(2,'0')}</span>
      </div>
      <div class="director-inspector-grid">
        <label class="director-field" style="grid-column:1/-1">Camera name
          <input id="directorViewName" maxlength="100" value="${esc(item.step_label||'Camera view')}">
        </label>
        <label class="director-field">Timeline position (sec)
          <input id="directorViewTime" type="number" min="0" step=".1" value="${Math.max(0,Number(item.time_offset)||0)}">
        </label>
        <label class="director-field">Fly duration (sec)
          <input id="directorFlyDuration" type="number" min=".1" max="30" step=".1" value="${Number(item.transition_duration)||1.05}">
        </label>
        <div style="grid-column:1/-1;font-size:9px;letter-spacing:.1em;color:#71808b;font-weight:800;margin-top:4px">CAMERA POSITION · X / Y / Z</div>
        ${(item.camera_state?.position||[0,0,0]).map((value,axis)=>`<label class="director-field">${['X','Y','Z'][axis]}<input id="directorPos${['X','Y','Z'][axis]}" type="number" step=".01" value="${Number(value)||0}"></label>`).join('')}
        <div style="grid-column:1/-1;font-size:9px;letter-spacing:.1em;color:#71808b;font-weight:800;margin-top:4px">LOOK AT TARGET · X / Y / Z</div>
        ${(item.camera_state?.target||[0,0,0]).map((value,axis)=>`<label class="director-field">${['X','Y','Z'][axis]}<input id="directorTarget${['X','Y','Z'][axis]}" type="number" step=".01" value="${Number(value)||0}"></label>`).join('')}
        <label class="director-field">Field of view
          <input id="directorFov" type="number" min="10" max="120" step="1" value="${Number(item.camera_state?.fov)||60}">
        </label>
        <label class="director-field" style="grid-column:1/-1">Path easing
          <select id="directorEasing">
            <option value="ease-in-out" ${(item.easing||'ease-in-out')==='ease-in-out'?'selected':''}>Smooth cinematic</option>
            <option value="linear" ${item.easing==='linear'?'selected':''}>Linear</option>
            <option value="ease-in" ${item.easing==='ease-in'?'selected':''}>Ease in</option>
            <option value="ease-out" ${item.easing==='ease-out'?'selected':''}>Ease out</option>
          </select>
        </label>
      </div>
      <button class="ac-btn lime full" id="directorSaveSettings" type="button" style="margin-top:8px">Save view settings</button>`;
  }

  function _renderTimeline() {
    if(!_ctx||!_timeline) return;
    const W=_timeline.width,H=_timeline.height;
    const all=states(), selected=selectedIndex();
    _ctx.clearRect(0,0,W,H);
    const bg=_ctx.createLinearGradient(0,0,0,H);
    bg.addColorStop(0,'#101922'); bg.addColorStop(1,'#070a0e');
    _ctx.fillStyle=bg; _ctx.fillRect(0,0,W,H);
    const last=all.length?Math.max(...all.map(s=>Number(s.time_offset)||0)):0;
    const maxTime=Math.max(6,last+1);
    const xFor=time=>18+(Math.max(0,Math.min(maxTime,time))/maxTime)*(W-36);
    _ctx.strokeStyle='rgba(190,215,230,.09)'; _ctx.lineWidth=1;
    for(let sec=0;sec<=maxTime;sec++) {
      const x=xFor(sec);
      _ctx.beginPath();_ctx.moveTo(x,12);_ctx.lineTo(x,H-12);_ctx.stroke();
      if(sec%2===0) { _ctx.fillStyle='#64717c';_ctx.font='9px Arial';_ctx.fillText(timeLabel(sec),x+3,10); }
    }
    const y=H*.57;
    _ctx.strokeStyle='rgba(44,204,230,.38)';_ctx.lineWidth=3;
    _ctx.beginPath();_ctx.moveTo(18,y);_ctx.lineTo(W-18,y);_ctx.stroke();
    if(all.length>1) {
      _ctx.strokeStyle='#24d9ef';_ctx.lineWidth=2;_ctx.beginPath();
      all.forEach((item,i)=>{
        const x=xFor(item.time_offset||0);
        i?_ctx.lineTo(x,y):_ctx.moveTo(x,y);
      });
      _ctx.stroke();
    }
    all.forEach((item,i)=>{
      const x=_drag?.id===item.id&&_draftTime!==null?xFor(_draftTime):xFor(item.time_offset||0);
      _ctx.save();_ctx.translate(x,y);
      _ctx.fillStyle=i===selected?'#ffbd4a':'#eafcff';
      _ctx.strokeStyle=i===selected?'#fff0c7':'#24d9ef';_ctx.lineWidth=i===selected?2.5:1.5;
      _ctx.beginPath();_ctx.moveTo(0,-9);_ctx.lineTo(8,0);_ctx.lineTo(0,9);_ctx.lineTo(-8,0);_ctx.closePath();_ctx.fill();_ctx.stroke();
      _ctx.fillStyle='#dce7ec';_ctx.font='bold 9px Arial';_ctx.textAlign='center';_ctx.fillText(String(i+1),0,24);
      _ctx.restore();
    });
    const duration=$('directorDuration');
    if(duration && !window.Fumoca4D?.isActive?.()) duration.textContent=timeLabel(last);
  }

  function _timelineTime(clientX) {
    const rect=_timeline.getBoundingClientRect();
    const x=(clientX-rect.left)/Math.max(1,rect.width)*_timeline.width;
    const all=states(),last=all.length?Math.max(...all.map(s=>Number(s.time_offset)||0)):0;
    const maxTime=Math.max(6,last+1);
    return Math.max(0,Math.min(maxTime,((x-18)/(_timeline.width-36))*maxTime));
  }
  function _onTimelineDown(event) {
    const all=states(); if(!all.length) return;
    const rect=_timeline.getBoundingClientRect();
    const x=(event.clientX-rect.left)/Math.max(1,rect.width)*_timeline.width;
    const last=Math.max(...all.map(s=>Number(s.time_offset)||0)),maxTime=Math.max(6,last+1);
    const xFor=t=>18+(Math.max(0,Math.min(maxTime,t))/maxTime)*(_timeline.width-36);
    let nearest=-1,dist=16;
    all.forEach((item,i)=>{const d=Math.abs(xFor(item.time_offset||0)-x);if(d<dist){dist=d;nearest=i;}});
    if(nearest<0) return;
    const id=all[nearest].id;
    _drag={id,index:nearest,startX:event.clientX,moved:false};
    _draftTime=Number(all[nearest].time_offset)||0;
    _timeline.setPointerCapture?.(event.pointerId);
    window.Fumoca4D?.selectKeyframe?.(nearest,{source:'timeline'});
    renderDirector();
  }
  function _onTimelineMove(event) {
    if(!_drag) return;
    if(Math.abs(event.clientX-_drag.startX)>3) _drag.moved=true;
    if(!_drag.moved) return;
    _draftTime=_timelineTime(event.clientX);
    _renderTimeline();
  }
  async function _onTimelineUp() {
    if(!_drag) return;
    const drag=_drag; _drag=null;
    const draft=_draftTime; _draftTime=null;
    if(drag.moved) {
      const i=states().findIndex(s=>s.id===drag.id);
      if(i>=0) {
        try {
          await window.Fumoca4D.updateKeyframe(i,{time_offset:draft});
          status('Camera keyframe retimed to '+draft.toFixed(1)+' seconds.');
        } catch(error) { status('Could not retime camera view: '+(error.message||String(error))); }
      }
    }
    renderDirector();
  }
  function _onTimelineCancel() { _drag=null;_draftTime=null;renderDirector(); }

  function _syncTransport() {
    const all=states();
    const playing=window.Fumoca4D?.isActive?.();
    const play=$('directorPlay');
    if(play) play.textContent=playing?'Ⅱ Pause path':'▶ Play path';
    const guides=$('directorToggleGuides');
    if(guides) guides.textContent=window.Fumoca4D?.areCameraGizmosVisible?.()?'Hide camera guides':'Show camera guides';
    const overlay=$('cameraDirectorOverlay');
    if(overlay) overlay.style.display=all.length?'flex':'none';
    const overlayLabel=$('directorOverlayLabel');
    const current=all[selectedIndex()];
    if(overlayLabel) overlayLabel.textContent=current?.step_label || 'No camera selected';
    const overlayPlay=$('directorOverlayPlay');
    if(overlayPlay) overlayPlay.textContent=playing?'Ⅱ':'▶';
    const overlayGuides=$('directorOverlayGuides');
    if(overlayGuides) overlayGuides.textContent=window.Fumoca4D?.areCameraGizmosVisible?.()?'Guides on':'Guides off';
    const markers=$('directorToggleMarkers');
    if(markers) markers.textContent=window.FumocaHotspotPro?.areMarkersVisible?.()?'Hide scene markers':'Show scene markers';
  }

  function renderDirector() {
    const all=states();
    _renderCards();
    _renderInspector();
    _renderTimeline();
    _syncTransport();
    // Keep the bottom Studio timeline's keyframe track in step after restores,
    // imports and removals, not only after "+ Keyframe".
    const clip=$('timelineKeyframeClip');
    if(clip) clip.textContent=all.length ? all.length+' camera view'+(all.length===1?'':'s') : 'Add a keyframe to start';
    if(!all.length) status('Ready · add your first camera view');
    else if(!$('directorStatus')?.textContent || $('directorStatus').textContent==='Ready · capture a view to begin') status(all.length+' camera view(s) ready');
  }

  return {
    init,destroy,addKeyframeFromCurrentView,autoGenerateMotionSteps,
    renderKeyframeList:renderDirector,renderDirector,
  };
})();

window.FumocaStudio=FumocaStudio;
export default FumocaStudio;
