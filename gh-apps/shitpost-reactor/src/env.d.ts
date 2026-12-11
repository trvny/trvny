import type { ReactorView } from '../models.ts';

declare global {
  namespace App {
    interface Locals {
      reactor?: ReactorView;
    }
  }
}
