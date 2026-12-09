import React,{useState} from 'react';
import {ChevronDown,Settings2} from 'lucide-react';
import BuyerIdentity from './BuyerIdentity.jsx';
import AssignmentBar from './AssignmentBar.jsx';
import ConversationActivity from './ConversationActivity.jsx';
import './conversation-details.css';
import {AssignedAgent} from './AgentAvatar.jsx';

function DetailsForConversation({api,conversation,actor,agents=[],onChanged,disabled=false}){
  const [open,setOpen]=useState(false);
  const assigned=conversation.assigned_user_id;
  const agent=agents.find(value=>value.id===assigned);
  const name=conversation.assigned_name||agent?.displayName||agent?.username;
  const mode=conversation.mode==='human'?'人工模式':'AI模式';
  const owner=name?'负责人：'+name:assigned?'已分配客服':conversation.mode==='human'||conversation.assignment_state==='waiting'?'待分配':'未分配客服';
  return <details className="conversation-details" open={open} onToggle={event=>setOpen(event.currentTarget.open)}>
    <summary aria-expanded={open}><span className="conversation-details-title"><Settings2 size={17} aria-hidden="true"/><strong>会话资料与分配</strong></span><span className="conversation-details-status">{mode}<span aria-hidden="true"> · </span>{assigned?<AssignedAgent api={api} conversation={conversation} agents={agents} size={22}/>:owner}</span><ChevronDown className="conversation-details-chevron" size={18} aria-hidden="true"/></summary>
    <div className="conversation-details-content">
      <section className="conversation-details-buyer" aria-label="买家资料"><h3>买家资料</h3><BuyerIdentity api={api} conversation={conversation} onChanged={onChanged} disabled={disabled}/></section>
      {actor?.id&&!actor.legacyLocal&&<fieldset className="conversation-details-assignment" disabled={disabled}><legend>客服分配</legend><AssignmentBar api={api} conversation={conversation} actor={actor} agents={agents} onChanged={onChanged}/></fieldset>}
      <section className="conversation-details-activity" aria-label="会话处理记录"><ConversationActivity api={api} conversationId={conversation.id} agents={agents}/></section>
    </div>
  </details>;
}

export function ConversationDetails(props){
  if(!props.conversation?.id)return null;
  // Remounting by ID resets the native disclosure and each nested editor when
  // moving to another buyer, without changing any of the existing operations.
  return <DetailsForConversation key={props.conversation.id} {...props}/>;
}

export default ConversationDetails;
