'use client';

import { createContext, useContext } from 'react';

/** The role whose screens are shown: the signed-in person's, or the one an admin previews. '' until known. */
export const ViewRoleContext = createContext('');
export const useViewRole = () => useContext(ViewRoleContext);

/** Dispatch staff see goods and quantities only: no money, purchase orders, or links to pages about them. */
export const useIsDispatch = () => useViewRole() === 'dispatch_ops';
