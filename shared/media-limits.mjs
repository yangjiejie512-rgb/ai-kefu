export const MIB=1024*1024;
export const MAX_CHAT_IMAGE_BYTES=30*MIB;
export const MAX_CHAT_ASSET_BYTES=200*MIB;
export const MAX_CHAT_TOTAL_BYTES=400*MIB;
export const MAX_CHAT_IMAGES=4;
export const WECHAT_MEDIA_BYTES=30*MIB;
export function chatAssetLimit(kind,platform){return kind==='audio'?10*MIB:platform==='wechat'?WECHAT_MEDIA_BYTES:kind==='image'?MAX_CHAT_IMAGE_BYTES:MAX_CHAT_ASSET_BYTES;}
export const CHAT_MEDIA_LIMIT_LABEL='图片≤30MB · 视频/文件≤200MB';
export const CHAT_MEDIA_LIMIT_ERROR='每条最多4个附件/商品卡片；图片≤30MB、音频≤10MB、视频/文件≤200MB，合计≤400MB。';
export const WECHAT_MEDIA_LIMIT_LABEL='微信图片/视频文件/文件≤30MB';
export const WECHAT_MEDIA_LIMIT_ERROR='微信每个附件最大30MB（音频10MB），每条最多4个附件/商品卡片。视频将作为文件发送，买家可下载查看。';
