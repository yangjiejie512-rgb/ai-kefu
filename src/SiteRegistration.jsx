import React from 'react';
import {ICP_REGISTRATION_NUMBER,ICP_REGISTRATION_URL,checkedIcpRegistrationNumber} from './site-registration.mjs';
import './site-registration.css';

export default function SiteRegistration({recordNumber=ICP_REGISTRATION_NUMBER}){
  const number=checkedIcpRegistrationNumber(recordNumber);
  if(!number)return null;
  return <footer className="site-registration" aria-label="网站备案信息">
    <a href={ICP_REGISTRATION_URL} target="_blank" rel="noopener noreferrer" title="工信部ICP备案查询">{number}</a>
  </footer>;
}
