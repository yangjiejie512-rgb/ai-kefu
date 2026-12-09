import {HUMAN_LEARNING_BEHAVIORS,HUMAN_LEARNING_TASKS,sanitizeHumanLearningText} from './human-learning-model.mjs';

// Learned cases are advisory examples, never facts, approved policies, source
// citations or capabilities. Exclude all database/shop/customer identifiers.
export function projectHumanLearningExamples(value){
  if(value?.advisoryOnly!==true||value?.authoritative!==false||!Array.isArray(value.items))return [];
  const principles=new Set(Object.values(HUMAN_LEARNING_BEHAVIORS));
  return value.items.slice(0,4).flatMap(item=>{
    if(!item||!principles.has(item.principle)||!HUMAN_LEARNING_TASKS.includes(item.task))return [];
    return [{task:item.task,principle:item.principle,
      intent:sanitizeHumanLearningText(item.intent||item.title||'',350),
      question:sanitizeHumanLearningText(item.exampleQuestion||'',600),
      ...(item.exampleReply?{reply:sanitizeHumanLearningText(item.exampleReply,240)}:{})}];
  });
}
