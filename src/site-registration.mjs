// Configure the public ICP number when building for a registered website.
export const ICP_REGISTRATION_NUMBER=import.meta.env?.VITE_ICP_REGISTRATION_NUMBER??'';
export const ICP_REGISTRATION_URL='https://beian.miit.gov.cn/';

export function checkedIcpRegistrationNumber(value=ICP_REGISTRATION_NUMBER){
  if(typeof value!=='string'||value.length>80)return '';
  const number=value.trim();
  return /^[京津沪渝冀豫云滇辽黑湘皖鲁新苏浙赣鄂桂甘陇晋蒙陕吉闽贵黔粤青藏川蜀宁琼兵]ICP备\d{6,20}号(?:-\d{1,3})?$/u.test(number)?number:'';
}
