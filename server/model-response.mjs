// Collect only the final answer. Reasoning deltas are never retained or returned.
export async function readModelResponse(response, streaming) {
  if (!streaming) return response.json();
  if (!response.body) throw new Error('Missing response stream');
  const decoder = new TextDecoder();
  let buffer = '', content = '', finish = null, usage = null, done = false, size = 0;
  const consume = block => {
    const data = block.split(/\r?\n/).filter(line => line.startsWith('data:'))
      .map(line => line.slice(5).trimStart()).join('\n');
    if (!data) return;
    if (data.trim() === '[DONE]') { done = true; return; }
    if (done) throw new Error('Data after stream end');
    const chunk = JSON.parse(data);
    if (chunk.error) throw new Error('Provider stream error');
    if (chunk.usage) usage = chunk.usage;
    const choice = chunk.choices?.find(c => c.index === 0) ?? chunk.choices?.[0];
    if (choice?.delta?.content != null) {
      if (typeof choice.delta.content !== 'string') throw new Error('Invalid content');
      content += choice.delta.content;
      if (content.length > 16000) throw new Error('Answer too large');
    }
    if (choice?.finish_reason) finish = choice.finish_reason;
  };
  for await (const bytes of response.body) {
    size += bytes.byteLength;
    if (size > 2 * 1024 * 1024) throw new Error('Response too large');
    buffer += decoder.decode(bytes, { stream: true });
    let boundary;
    while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
      consume(buffer.slice(0, boundary.index));
      buffer = buffer.slice(boundary.index + boundary[0].length);
    }
    if (done) break;
  }
  buffer += decoder.decode();
  if (buffer.trim()) consume(buffer);
  if (!done || !finish) throw new Error('Incomplete response stream');
  return { choices: [{ message: { content }, finish_reason: finish }], usage };
}
