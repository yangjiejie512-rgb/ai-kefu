import React from 'react';
import {shouldShowAddressVisibilityNotice} from '../shared/address-message-visibility.mjs';
import './address-message-visibility.css';

export default function AddressMessageVisibility({message}){
  return shouldShowAddressVisibilityNotice(message)?<small className="address-message-visibility">地址或电话有隐藏部分，不能直接用于改址；请通过订单提交改址申请。</small>:null;
}
