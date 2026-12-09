export const DEFAULT_RECOMMENDATION_LIMIT=6;
export const MAX_RECOMMENDATION_LIMIT=8;

/** UI/channel caps may reduce a request, but never expand it beyond the hard cap. */
export function recommendationLimit(value,cap=MAX_RECOMMENDATION_LIMIT){
  const limit=Number.isInteger(value)&&value>0?value:DEFAULT_RECOMMENDATION_LIMIT;
  const boundary=Number.isInteger(cap)&&cap>0?Math.min(cap,MAX_RECOMMENDATION_LIMIT):MAX_RECOMMENDATION_LIMIT;
  return Math.min(limit,boundary);
}
