import React from'react';
import ReceivedCard from'./ReceivedCard.jsx';
import {MAX_RECOMMENDATION_LIMIT}from'../shared/recommendation-limits.mjs';
import './message-product-cards.css';

export default function MessageProductCards({meta={},api,accountId}){
  const cards=Array.isArray(meta.productCards)?meta.productCards.slice(0,MAX_RECOMMENDATION_LIMIT):meta.productCard?[meta.productCard]:[];
  const valid=cards.filter(card=>typeof card?.id==='string'&&/^\d{1,32}$/.test(card.id));
  if(!valid.length)return null;
  return <div className="message-product-cards">{valid.map((card,index)=><section key={card.id}>
    {valid.length>1&&<small className="message-product-card-index">第 {index+1} 款</small>}
    <ReceivedCard card={{...card,type:'product'}} type="product" api={api} accountId={accountId||card.accountId}/>
  </section>)}</div>;
}
