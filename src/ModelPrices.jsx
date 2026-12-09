import React,{useState} from 'react';
import {Search,ExternalLink,Calculator} from 'lucide-react';
import prices from './data/qwen-prices-20261124.json';
import './model-prices.css';

const common=[
  {id:'qwen3.7-flash',input:0.2,output:0.8,thinking:0.8,tier:'≤32K',note:'当前客服使用，建议先测试'},
  {id:'qwen3.8-flash',input:0.8,output:2.7,thinking:2.7,tier:'≤1M',note:'官方当前推荐的 Flash'},
  {id:'qwen-plus',input:0.8,output:2,thinking:8,tier:'≤128K',note:'思考模式输出单价更高'},
  {id:'qwen3.5-plus',input:0.8,output:4.8,thinking:4.8,tier:'≤128K',note:'历史 Plus 型号'},
  {id:'qwen3.7-plus',input:2,output:8,thinking:8,tier:'≤256K',note:'原价；官方页面另标限时 8 折'},
  {id:'qwen4-max',input:10,output:30,thinking:30,tier:'≤1M',note:'复杂任务，客服未必需要'},
];
export default function ModelPrices(){
  const [query,setQuery]=useState(''),[category,setCategory]=useState('全部'),[count,setCount]=useState(1000),[input,setInput]=useState(2000),[output,setOutput]=useState(200),[reasoning,setReasoning]=useState(1000);
  const groups=[...new Set(prices.tables.map(t=>t.category))];
  const tables=prices.tables.filter(t=>(category==='全部'||t.category===category)&&(!query||[t.category,t.section,...t.rows.flatMap(r=>r.map(c=>c.text))].join(' ').toLowerCase().includes(query.toLowerCase())));
  const numeric=set=>e=>set(Math.max(0,Math.min(10000000,Number(e.target.value)||0)));
  return <div className="model-prices-page">
    <div className="info-banner soft"><ExternalLink size={18}/><div><strong>本页费用表适用于千问</strong><p>Kimi 和豆包的型号、地域及计费规则不同，请查看各自官方价格；下方估算不适用于这两家。</p><div className="text-links"><a href="https://platform.kimi.com/docs/pricing/chat" target="_blank" rel="noreferrer">Kimi 官方计费</a><a href="https://www.volcengine.com/pricing?product=ark" target="_blank" rel="noreferrer">火山方舟官方计费</a></div></div></div>
    <div className="info-banner soft"><ExternalLink size={18}/><div><strong>官方公开价格 · {prices.region} · 人民币</strong><p>{prices.checkedAt} 核对，官方页面更新时间 {prices.sourceUpdatedAt}。展示页面当前列出的千问型号、快照及阶梯；不含其他地域或未列出的归档型号。表中其他向量型号保留为官方同表对照。</p><a href={prices.sourceUrl} target="_blank" rel="noreferrer">打开官方完整价格表（可切换地域）</a></div></div>
    <section className="panel"><div className="panel-title"><h2>客服常用模型对比</h2><span className="muted small">元 / 百万 Token · 标准原价</span></div><div className="price-table-scroll"><table className="price-table"><thead><tr><th>模型</th><th>单次输入范围</th><th>输入</th><th>普通输出</th><th>思考输出</th><th>说明</th></tr></thead><tbody>{common.map(m=><tr key={m.id}><td>{m.id}</td><td>{m.tier}</td><td>¥{m.input}</td><td>¥{m.output}</td><td>¥{m.thinking}</td><td>{m.note}</td></tr>)}</tbody></table></div><p className="muted small">思考输出包含思考内容和最终回答。输入包括问题、历史对话、商品资料和固定话术。输入超出表中范围会进入另一档单价；优惠、缓存、免费额度以账户账单为准。</p></section>
    <section className="panel"><div className="panel-title"><h2><Calculator size={18}/> 估算模型费用</h2><span className="muted small">这是估算，不是账单或消费限制</span></div><div className="price-estimate-fields">{[['AI 调用次数',count,setCount],['每次输入 Token',input,setInput],['每次回答 Token',output,setOutput],['每次思考 Token',reasoning,setReasoning]].map(([label,value,set])=><label className="field" key={label}><span>{label}</span><input type="number" min="0" max="10000000" value={value} onChange={numeric(set)}/></label>)}</div><div className="price-estimates">{common.map(m=>{const limit=m.tier==='≤32K'?32000:m.tier==='≤128K'?128000:m.tier==='≤256K'?256000:1000000;return <div key={m.id}><strong>{m.id}</strong><span>{input>limit?'输入超出此档，请查下方阶梯':`约 ¥${(count*(input*m.input+(output+reasoning)*(reasoning?m.thinking:m.output))/1e6).toFixed(2)}`}</span></div>;})}</div><p className="muted small">固定话术直接匹配的消息不算 AI 调用；AI 同义识别需要计入。思考 Token 填 0 可估算非思考费用。未计服务器、消息平台等其他费用。</p></section>
    <section className="panel"><div className="panel-title"><h2>千问各系列价格目录</h2><span className="muted small">{prices.modelIds.length} 个型号名称（含快照） · {prices.tables.length} 张官方表</span></div><div className="price-filters"><div className="search-field"><Search size={17}/><input aria-label="搜索模型价格" value={query} onChange={e=>setQuery(e.target.value)} placeholder="输入型号或系列，例如 flash、语音、embedding"/></div><select aria-label="模型价格类别" value={category} onChange={e=>setCategory(e.target.value)}>{['全部',...groups].map(x=><option key={x}>{x}</option>)}</select></div><p className="muted small">找到 {tables.length} 张表。展开系列可查看所有阶梯、模式、单位与免费额度。搜索会保留整张表，便于理解合并单元格。</p>{tables.map((t,i)=><details className="price-detail" key={t.category+t.section+i} open={!!query||undefined}><summary>{t.section||t.category}<span>{t.category} · 北京</span></summary><div className="price-table-scroll"><table className="price-table"><tbody>{t.rows.map((row,ri)=><tr key={ri}>{row.map((c,ci)=>ri===0?<th key={ci} rowSpan={c.rowSpan} colSpan={c.colSpan}>{c.text}</th>:<td key={ci} rowSpan={c.rowSpan} colSpan={c.colSpan}>{c.text}</td>)}</tr>)}</tbody></table></div></details>)}{!tables.length&&<p>没有匹配的型号，请尝试系列名称，或前往官方价格表查询。</p>}</section>
  </div>;
}
