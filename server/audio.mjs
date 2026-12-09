export const MAX_AUDIO_BYTES=10*1024*1024;
export function audioMime(bytes){
  if(bytes.length>=44&&bytes.subarray(0,4).toString()==='RIFF'&&bytes.subarray(8,12).toString()==='WAVE')return 'audio/wav';
  if(bytes.length>=10&&(bytes.subarray(0,3).toString()==='ID3'||(bytes[0]===255&&(bytes[1]&224)===224)))return 'audio/mpeg';
  if(bytes.length>=28&&bytes.subarray(0,4).toString()==='OggS')return 'audio/ogg';
  if(bytes.length>=16&&bytes.subarray(0,4).equals(Buffer.from('1a45dfa3','hex')))return 'audio/webm';
  return null;
}
