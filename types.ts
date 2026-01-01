
export enum Language {
  ENGLISH = 'anglais',
  DUTCH = 'néerlandais',
  UKRAINIAN = 'ukrainien',
  SPANISH = 'espagnol',
  THAI = 'thaï',
  RUSSIAN = 'russe',
  ITALIAN = 'italien',
  GERMAN = 'allemand'
}

export interface TranslationEntry {
  id: string;
  role: 'user' | 'model';
  text: string;
  timestamp: number;
  language: string;
}

export interface VoiceConfig {
  name: string;
  code: string;
}
