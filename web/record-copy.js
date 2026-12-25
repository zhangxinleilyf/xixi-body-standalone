/** Copy only the explicitly selected message; no remote requests. */
export async function copyMessageText(text, { clipboard=globalThis.navigator?.clipboard, document=globalThis.document }={}) {
  if (!text) return false;
  if (clipboard?.writeText) {
    try { await clipboard.writeText(text); return true; } catch {}
  }
  if (!document?.body || typeof document.execCommand!=='function') return false;
  const active=document.activeElement;
  const selection=document.getSelection?.();
  const ranges=selection?Array.from({length:selection.rangeCount},(_,i)=>selection.getRangeAt(i).cloneRange()):[];
  const input=document.createElement('textarea');
  input.value=text;input.readOnly=true;input.style.cssText='position:fixed;left:0;top:0;opacity:0;pointer-events:none;font-size:16px;';
  document.body.appendChild(input);
  try {
    input.focus({preventScroll:true});input.select();input.setSelectionRange(0,text.length);
    return document.execCommand('copy')===true;
  } catch { return false; }
  finally {
    input.remove();active?.focus?.({preventScroll:true});
    if(selection){selection.removeAllRanges();for(const range of ranges)selection.addRange(range);}
  }
}
