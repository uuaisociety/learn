"use client";

import dynamic from "next/dynamic";

// Neither renderer belongs to the desk's initial bundle.
export const GraphView = dynamic(() => import("../graph-view").then(m => m.GraphView));
export const MinimalHome = dynamic(() => import("../minimal-home").then(m => m.MinimalHome));
