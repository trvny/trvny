import { MEME_TEMPLATES } from '../templates.mjs';
import { OUTPUT_LANGUAGES } from '../languages.mjs';

const contentSchema = { oneOf: [
  { type: 'object', additionalProperties: false, required: ['kind', 'text'], properties: {
    kind: { type: 'string', const: 'text' }, title: { type: 'string', maxLength: 120 }, text: { type: 'string', maxLength: 2400 } } },
  { type: 'object', additionalProperties: false, required: ['kind', 'template', 'top_text', 'bottom_text'], properties: {
    kind: { type: 'string', const: 'meme' }, title: { type: 'string', maxLength: 120 },
    template: { type: 'string', enum: MEME_TEMPLATES.map(item => item.id) },
    top_text: { type: 'string', maxLength: 220 }, bottom_text: { type: 'string', maxLength: 220 },
    font: { type: 'string', enum: ['impact', 'notosans', 'kalam', 'titilliumweb'] }, color: { type: 'string', enum: ['white,black', 'yellow,black', 'black,white'] },
    layout: { type: 'string', enum: ['default', 'top'] } } },
] };
export const hubSchema = { type: 'object', additionalProperties: false, required: ['content', 'language'], properties: {
  content: contentSchema, language: { type: 'string', enum: OUTPUT_LANGUAGES.map(item => item.code) },
  id: { type: 'string' }, revision: { type: 'string' },
} };
