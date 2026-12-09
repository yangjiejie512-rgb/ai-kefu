export function createReminderSound(createContext){
  let context=null,enabled=false;
  const active=new Set();
  function stop(){
    for(const voice of active){try{voice.stop();}catch{}}
    active.clear();
  }
  return {
    async enable(){
      enabled=false;
      context??=createContext();
      await context.resume();
      if(context.state!=='running')throw new Error('浏览器未允许播放提示音，请再次点击开启。');
      enabled=true;
    },
    play(){
      if(!enabled||context?.state!=='running')return false;
      stop();
      try{
        for(const [index,frequency] of [659,784,988].entries()){
          const voice=context.createOscillator(),volume=context.createGain();
          const start=context.currentTime+index*.19;
          voice.type='sine';voice.frequency.value=frequency;
          volume.gain.setValueAtTime(0,start);
          volume.gain.linearRampToValueAtTime(.09,start+.025);
          volume.gain.linearRampToValueAtTime(0,start+.16);
          voice.connect(volume);volume.connect(context.destination);
          active.add(voice);
          voice.onended=()=>{active.delete(voice);voice.disconnect();volume.disconnect();};
          voice.start(start);voice.stop(start+.17);
        }
        return true;
      }catch{stop();enabled=false;return false;}
    },
    silence(){stop();},
    disable(){enabled=false;stop();},
    async dispose(){enabled=false;stop();try{await context?.close();}catch{}context=null;}
  };
}
