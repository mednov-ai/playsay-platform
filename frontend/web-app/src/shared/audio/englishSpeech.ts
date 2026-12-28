/** Prepares slow English speech with a voice installed on the device; null when there is none. */
export function createEnglishUtterance(text: string, language: string): SpeechSynthesisUtterance | null {
  const voices = window.speechSynthesis?.getVoices().filter((voice) => voice.localService && /^en(?:-|$)/i.test(voice.lang)) ?? [];
  const voice = voices.find((candidate) => candidate.lang.toLowerCase() === language.toLowerCase()) ?? voices[0];
  if (!voice) return null;
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.voice = voice;
  utterance.lang = voice.lang;
  utterance.rate = 0.85;
  return utterance;
}
