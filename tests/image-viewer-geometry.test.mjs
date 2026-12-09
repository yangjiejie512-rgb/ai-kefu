import test from 'node:test';
import assert from 'node:assert/strict';
import {MIN_IMAGE_SCALE,MAX_IMAGE_SCALE,clampImageScale,fitImageScale,imageView,zoomImageAt,panImageBy,wheelImageScale} from '../src/image-viewer-geometry.mjs';

const near=(actual,expected)=>assert.ok(Math.abs(actual-expected)<1e-9,`${actual} != ${expected}`);
const original={naturalWidth:2000,naturalHeight:1400,viewportWidth:800,viewportHeight:600,scale:1};

test('wheel zoom keeps the image point under the cursor when the picture fills the stage',()=>{
  const current=imageView({...original,x:-450,y:-300}),pointer={x:217,y:163};
  const point={x:(pointer.x-current.x)/current.scale,y:(pointer.y-current.y)/current.scale};
  const next=zoomImageAt(current,1.75,pointer);
  near(next.x+point.x*next.scale,pointer.x);near(next.y+point.y*next.scale,pointer.y);
  const restored=zoomImageAt(next,1,pointer);near(restored.x,current.x);near(restored.y,current.y);
});

test('zoom buttons anchor at the viewing centre and continue from the dragged position',()=>{
  const dragged=panImageBy({...original,x:-500,y:-300},-90,60);
  const next=zoomImageAt(dragged,2);
  const x=(dragged.viewportWidth/2-dragged.x)/dragged.scale,y=(dragged.viewportHeight/2-dragged.y)/dragged.scale;
  near(next.x+x*next.scale,next.viewportWidth/2);near(next.y+y*next.scale,next.viewportHeight/2);
  assert.notEqual(next.x,(next.viewportWidth-next.width)/2,'do not recenter a dragged image on every zoom');
});

test('left-button pan reaches each edge without exposing a blank strip',()=>{
  const start=imageView(original),upper=panImageBy(start,100000,100000),lower=panImageBy(start,-100000,-100000);
  assert.equal(upper.x,0);assert.equal(upper.y,0);
  assert.equal(lower.x,800-2000);assert.equal(lower.y,600-1400);
  const moved=panImageBy(start,48,-31);assert.equal(moved.x,start.x+48);assert.equal(moved.y,start.y-31);
});

test('fitted images stay centred and a mixed-size picture pans on only its overflowing axis',()=>{
  const fitted=imageView({...original,scale:fitImageScale(2000,1400,800,600)}),moved=panImageBy(fitted,1000,-1000);
  near(moved.x,(800-moved.width)/2);near(moved.y,(600-moved.height)/2);
  const tall=imageView({naturalWidth:300,naturalHeight:2000,viewportWidth:800,viewportHeight:600,scale:1});
  const shifted=panImageBy(tall,500,-150);assert.equal(shifted.x,250);assert.equal(shifted.y,tall.y-150);
  const shrunk=zoomImageAt(shifted,.1,{x:0,y:0});near(shrunk.x,(800-30)/2);near(shrunk.y,(600-200)/2);
});

test('wheel units handle mice and touchpads without an uncontrolled jump',()=>{
  near(wheelImageScale(1,-100),1.25);near(wheelImageScale(1,100),.8);
  near(wheelImageScale(1,1,1),wheelImageScale(1,16,0));
  near(wheelImageScale(1,1,2,600),wheelImageScale(1,600,0));
  assert.ok(wheelImageScale(1,-.5)>1&&wheelImageScale(1,-.5)<1.01);
  assert.equal(wheelImageScale(1,0),1);
});

test('repeated wheel input respects zoom limits while all offsets remain bounded',()=>{
  let next=imageView(original);
  for(let i=0;i<200;i++)next=zoomImageAt(next,wheelImageScale(next.scale,-120),{x:78,y:431});
  assert.equal(next.scale,MAX_IMAGE_SCALE);
  assert.ok(next.x<=0&&next.x>=next.viewportWidth-next.width);assert.ok(next.y<=0&&next.y>=next.viewportHeight-next.height);
  for(let i=0;i<200;i++)next=zoomImageAt(next,wheelImageScale(next.scale,120),{x:78,y:431});
  assert.equal(next.scale,MIN_IMAGE_SCALE);assert.equal(next.x,(800-next.width)/2);assert.equal(next.y,(600-next.height)/2);
});

test('fit and scale bounds remain valid before load and on a tiny or resized stage',()=>{
  assert.equal(fitImageScale(0,0,800,600),1);
  assert.equal(fitImageScale(100,100,800,600),1);
  assert.equal(fitImageScale(12000,10000,1,1),MIN_IMAGE_SCALE);
  assert.equal(clampImageScale(Infinity),MAX_IMAGE_SCALE);assert.equal(clampImageScale(-1),MIN_IMAGE_SCALE);assert.equal(clampImageScale(NaN),1);
  const resized=imageView({...original,viewportWidth:2400,viewportHeight:1600,x:-300,y:-300});assert.equal(resized.x,200);assert.equal(resized.y,100);
  for(const property of ['x','y','width','height','scale'])assert.ok(Number.isFinite(imageView({})[property]));
});
