declare module 'shpjs' {
  /** Zipped shapefile to GeoJSON, reprojected to WGS 84 with its .prj file. */
  export default function shp(data: ArrayBuffer): Promise<unknown>;
}
