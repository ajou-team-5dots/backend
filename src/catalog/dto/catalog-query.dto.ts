import { z } from 'zod';

import { dataVersionQuery } from '../../common/screen-query.js';

/** GET /catalog takes no values: only `v`, which does not change the response. */
export const catalogQuerySchema = z.object({ v: dataVersionQuery });

export type CatalogQueryDto = z.infer<typeof catalogQuerySchema>;
