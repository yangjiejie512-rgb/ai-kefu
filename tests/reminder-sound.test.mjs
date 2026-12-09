import test from 'node:test';
import assert from 'node:assert/strict';
import {createReminderSound} from '../src/reminder-sound.mjs';

function fixture({blocked=false}={}){
  const voices=[];let creations=0;
  const context={state:'suspended',currentTime:2,destination:{},
    async resume(){if(!blocked)this.state='running';},
    async close(){this.state='closed';},
    createOscillator(){const voice={frequency:{},stops:[],connect(){},disconnect(){},start(at){this.startAt=at;},stop(at){this.stops.push(at);}};voices.push(voice);return voice;},
    createGain(){return {gain:{setValueAtTime(){},linearRampToValueAtTime(){}},connect(){},disconnect(){}};}
  };
  const sound=createReminderSound(()=>{creations++;return context;});
  return {sound,context,voices,creations:()=>creations};
}

test('audio is silent and no context is created before explicit enabling',async()=>{
  const f=fixture();assert.equal(f.sound.play(),false);assert.equal(f.creations(),0);
  await f.sound.enable();assert.equal(f.sound.play(),true);assert.equal(f.voices.length,3);
  assert.ok(f.voices[2].startAt>f.voices[0].startAt);
  await f.sound.dispose();
});

test('blocked audio activation reports failure instead of pretending sound is enabled',async()=>{
  const f=fixture({blocked:true});await assert.rejects(f.sound.enable(),/未允许/);
  assert.equal(f.sound.play(),false);assert.equal(f.voices.length,0);await f.sound.dispose();
});

test('turning sound off cancels scheduled tones and prevents subsequent playback',async()=>{
  const f=fixture();await f.sound.enable();f.sound.play();f.sound.disable();
  assert.ok(f.voices.every(v=>v.stops.at(-1)===undefined));
  assert.equal(f.sound.play(),false);assert.equal(f.voices.length,3);await f.sound.dispose();
});

test('acknowledging the last request can silence tones without forgetting the enabled preference',async()=>{
  const f=fixture();await f.sound.enable();f.sound.play();f.sound.silence();
  assert.ok(f.voices.every(v=>v.stops.at(-1)===undefined));
  assert.equal(f.sound.play(),true);assert.equal(f.creations(),1);await f.sound.dispose();
  assert.equal(f.context.state,'closed');assert.equal(f.sound.play(),false);
});

test('a suspended browser or audio failure cannot claim successful playback',async()=>{
  const f=fixture();await f.sound.enable();f.context.state='suspended';assert.equal(f.sound.play(),false);
  f.context.state='running';f.context.createOscillator=()=>{throw new Error('device unavailable');};
  assert.equal(f.sound.play(),false);await f.sound.dispose();
});
