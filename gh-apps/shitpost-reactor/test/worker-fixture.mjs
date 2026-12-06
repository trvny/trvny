import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import ReactorPage from '../src/components/ReactorPage.astro';
import { createWorker } from '../worker.mjs';

const container = await AstroContainer.create();
export default createWorker((request, view) => container.renderToResponse(ReactorPage, {
  request, props: { view },
}));
