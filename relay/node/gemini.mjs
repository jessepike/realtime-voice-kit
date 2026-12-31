export async function mintGemini({ key, upstream, signal, read }) {
  const setup = {
    model: 'models/gemini-live-1',
    generationConfig: { responseModalities: ['AUDIO'] },
    systemInstruction: { parts: [{ text: 'Keep replies short. Use add_item for requested draft checklist additions only. Never approve anything.' }] },
    inputAudioTranscription: {}, outputAudioTranscription: {},
    tools: [{ functionDeclarations: [{
      name: 'add_item', description: 'Append one short item to a draft checklist.',
      parameters: { type: 'OBJECT', properties: { text: { type: 'STRING' } }, required: ['text'] }
    }] }]
  }
  const now = Date.now()
  const result = await upstream('https://generativelanguage.googleapis.com/v1beta/auth_tokens', {
    method: 'POST', signal, redirect: 'error', cache: 'no-store',
    headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ uses: 1, expireTime: new Date(now + 300000).toISOString(),
      newSessionExpireTime: new Date(now + 60000).toISOString(), bidiGenerateContentSetup: setup })
  })
  if (!result.ok || result.redirected) { await result.body?.cancel(); throw Error() }
  const { name } = JSON.parse(await read(result, signal))
  if (typeof name !== 'string' || !/^auth_tokens\/[A-Za-z0-9._~+/-]{8,8192}={0,2}$/.test(name) || name.includes(key)) throw Error()
  return { token: name, setup }
}
