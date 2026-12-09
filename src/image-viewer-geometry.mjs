export const MIN_IMAGE_SCALE=.05;
export const MAX_IMAGE_SCALE=8;

const finite=(value,fallback)=>Number.isFinite(value)?value:fallback;
const positive=(value,fallback=1)=>Math.max(1,finite(value,fallback));

export function clampImageScale(value){
  if(value===Infinity)return MAX_IMAGE_SCALE;
  return Math.max(MIN_IMAGE_SCALE,Math.min(MAX_IMAGE_SCALE,finite(value,1)));
}

export function fitImageScale(naturalWidth,naturalHeight,viewportWidth,viewportHeight){
  if(!(naturalWidth>0&&naturalHeight>0))return 1;
  return clampImageScale(Math.min(1,Math.max(1,viewportWidth-32)/naturalWidth,Math.max(1,viewportHeight-32)/naturalHeight));
}

function boundedOffset(value,imageSize,viewportSize){
  if(imageSize<=viewportSize)return (viewportSize-imageSize)/2;
  return Math.max(viewportSize-imageSize,Math.min(0,finite(value,(viewportSize-imageSize)/2)));
}

// x/y are the image's upper-left position in the visible stage, rather than a
// scroll position. Smaller images stay centred; larger images cannot be dragged
// completely out of view or leave an empty strip at an edge.
export function imageView(input={}){
  const naturalWidth=positive(input.naturalWidth),naturalHeight=positive(input.naturalHeight);
  const viewportWidth=positive(input.viewportWidth),viewportHeight=positive(input.viewportHeight);
  const scale=clampImageScale(input.scale),width=naturalWidth*scale,height=naturalHeight*scale;
  return {naturalWidth,naturalHeight,viewportWidth,viewportHeight,scale,width,height,
    x:boundedOffset(input.x,width,viewportWidth),y:boundedOffset(input.y,height,viewportHeight)};
}

export function zoomImageAt(input,nextScale,point={}){
  const view=imageView(input),scale=clampImageScale(nextScale),ratio=scale/view.scale;
  const x=Math.max(0,Math.min(view.viewportWidth,finite(point.x,view.viewportWidth/2)));
  const y=Math.max(0,Math.min(view.viewportHeight,finite(point.y,view.viewportHeight/2)));
  return imageView({...view,scale,x:x-(x-view.x)*ratio,y:y-(y-view.y)*ratio});
}

export function panImageBy(input,deltaX,deltaY){
  const view=imageView(input);
  return imageView({...view,x:view.x+finite(deltaX,0),y:view.y+finite(deltaY,0)});
}

// Browsers report wheel movement as pixels, text lines, or whole pages. Keep
// all three usable, including the small deltas produced by a touchpad.
export function wheelImageScale(scale,deltaY,deltaMode=0,viewportHeight=800){
  const unit=deltaMode===1?16:deltaMode===2?positive(viewportHeight):1;
  const delta=Math.max(-1000,Math.min(1000,finite(deltaY,0)*unit));
  return clampImageScale(clampImageScale(scale)*Math.exp(-delta*Math.log(1.25)/100));
}
