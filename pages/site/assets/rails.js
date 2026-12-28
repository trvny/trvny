(() => {
const key = Symbol.for('travny.rails');
if (document[key]) return;
document[key] = true;
const mounted = new WeakSet();
// Native scroll snapping; no carousel dependencies or offscreen animation.
function setupRail(trackId, dotsId, delay, allWidths = false) {
  const track=document.getElementById(trackId);
  const nav=document.getElementById(dotsId);
  if(!track||!nav||mounted.has(track))return;
  mounted.add(track);
  const slides=[...track.children],buttons=[...nav.querySelectorAll("button[data-slide]")];
  const mobile=matchMedia("(max-width:640px)");
  const reduced=matchMedia("(prefers-reduced-motion:reduce)");
  const enabled=()=>allWidths||mobile.matches;
  let observer;
  let visible=false,pauseUntil=0,frame=0,paused=false,hovered=false;
  if(allWidths){
    for(const element of [track,nav]){
      element.addEventListener("pointerenter",event=>{if(event.pointerType==="mouse")hovered=true;});
      element.addEventListener("pointerleave",()=>{hovered=false;});
    }
  }
  const updateMotion=()=>{toggle.hidden=reduced.matches;};
  const toggle=nav.querySelector("[data-rail-toggle]");
  if(toggle){
    toggle.hidden=reduced.matches;
    toggle.addEventListener("click",()=>{
      paused=!paused;
      const [text,label]=(toggle.lang==="pl"
        ?[["Pauza","Wstrzymaj automatyczne przewijanie"],["Wznów","Wznów automatyczne przewijanie"]]
        :[["Pause","Pause automatic rotation"],["Resume","Resume automatic rotation"]])[Number(paused)];
      toggle.textContent=text;
      toggle.setAttribute("aria-label",label);
    });
    if(typeof reduced.addEventListener==="function")reduced.addEventListener("change",updateMotion);
  }
  const select=index=>buttons.forEach((button,i)=>button.setAttribute("aria-pressed",String(i===index)));
  function current(){
    const first=slides[0].offsetLeft;
    let best=0,distance=Infinity;
    slides.forEach((slide,i)=>{
      const delta=Math.abs(slide.offsetLeft-first-track.scrollLeft);
      if(delta<distance){best=i;distance=delta;}
    });
    return best;
  }
  function show(index){
    track.scrollTo({left:slides[index].offsetLeft-slides[0].offsetLeft,
      behavior:reduced.matches?"auto":"smooth"});
    select(index);
  }
  buttons.forEach((button,i)=>button.addEventListener("click",()=>{pauseUntil=Date.now()+delay*2;show(i);}));
  ["pointerdown","touchstart","wheel","keydown"].forEach(type=>
    track.addEventListener(type,()=>{pauseUntil=Date.now()+delay*2;},{passive:true}));
  let touchStart=null;
  track.addEventListener("touchstart",event=>{
    const touch=event.touches[0];
    if(!enabled()||!touch||event.target.closest("input, select, button, audio")){touchStart=null;return;}
    const max=Math.max(0,track.scrollWidth-track.clientWidth);
    touchStart={x:touch.clientX,y:touch.clientY,atStart:track.scrollLeft<=2,atEnd:track.scrollLeft>=max-2};
  },{passive:true});
  track.addEventListener("touchend",event=>{
    const touch=event.changedTouches[0],start=touchStart;
    touchStart=null;
    if(!start||!touch)return;
    const dx=touch.clientX-start.x,dy=touch.clientY-start.y;
    if(Math.abs(dx)<50||Math.abs(dx)<Math.abs(dy)*1.2)return;
    if(start.atEnd&&dx<0)show(0);
    else if(start.atStart&&dx>0)show(slides.length-1);
  },{passive:true});
  track.addEventListener("touchcancel",()=>{touchStart=null;},{passive:true});
  track.addEventListener("scroll",()=>{
    if(frame)return;
    frame=requestAnimationFrame(()=>{frame=0;if(enabled())select(current());});
  },{passive:true});
  if("IntersectionObserver" in window){
    observer=new IntersectionObserver(entries=>{
      visible=entries.some(entry=>entry.isIntersecting&&entry.intersectionRatio>=.35);
    },{threshold:[0,.35]});
    observer.observe(track);
  }else{visible=true;}
  const interval=setInterval(()=>{
    const focused=document.activeElement;
    const keyboardFocus=focused&&((track.contains(focused)&&focused.matches("input, select, :focus-visible"))||
      (nav.contains(focused)&&focused.matches(":focus-visible")));
    if(paused||hovered||!enabled()||reduced.matches||document.hidden||!visible||Date.now()<pauseUntil||keyboardFocus)return;
    show((current()+1)%slides.length);
  },delay);
  document.addEventListener("astro:after-swap",()=>{
    clearInterval(interval);
    observer?.disconnect();
    reduced.removeEventListener?.("change",updateMotion);
    if(frame)cancelAnimationFrame(frame);
  },{once:true});
}
function mountRails() {
  setupRail("featureRail","featureDots",10000);
  setupRail("benchRail","benchDots",19000);
  setupRail("featuredRail","featuredDots",15000,true);
}
mountRails();
document.addEventListener("astro:page-load",mountRails);
})();
