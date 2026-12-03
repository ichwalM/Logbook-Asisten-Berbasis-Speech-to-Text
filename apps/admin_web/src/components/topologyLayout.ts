import type { ComponentId } from '../pages/stagingTopology';

export type Bounds = readonly [number, number, number, number];
export const mapWidth = 1200;
export const mapHeight = 712;

export function position([x, y, width, height]: Bounds) {
  return { left: x / mapWidth * 100 + '%', top: y / mapHeight * 100 + '%', width: width / mapWidth * 100 + '%', height: height / mapHeight * 100 + '%' };
}

function service(x: number, y: number): Bounds {
  return [x, y, 144, 64];
}

export const nodeBounds: Partial<Record<ComponentId, Bounds>> = {
  'public-ingress': [440, 32, 320, 62],
  'tunnel-master': service(46, 214), 'caddy-master': service(210, 214),
  'mysql-node3': service(46, 505), 'monitor-master': service(210, 505),
  'api-1': service(446, 311), 'worker-1': service(610, 311),
  'mysql-router-1': service(446, 408), 'minio-1': service(610, 408),
  'mysql-node1': service(446, 505), 'monitor-vm1': service(610, 505),
  'tunnel-vm2': service(846, 214), 'caddy-vm2': service(1010, 214),
  'api-2': service(846, 311), 'worker-2': service(1010, 311),
  'mysql-router-2': service(846, 408), 'minio-2': service(1010, 408),
  'mysql-node2': service(846, 505), 'monitor-vm2': service(1010, 505),
  'router-a': [87, 649, 476, 49], 'router-b': [637, 649, 476, 49],
};

export const paths: Record<string, string> = {
  'client-ingress': 'M308 63H437M892 63H763',
  'ingress-tunnel-master': 'M600 94V110Q600 120 590 120H30Q20 120 20 130V236Q20 246 30 246H43',
  'ingress-tunnel-vm2': 'M600 94V110Q600 120 610 120H810Q820 120 820 130V236Q820 246 830 246H843',
  'tunnel-caddy-master': 'M190 246H207',
  'tunnel-caddy-vm2': 'M990 246H1007',
  'caddy-master-api1': 'M354 241H379Q391 241 391 253V333Q391 343 401 343H443',
  'caddy-master-api2': 'M354 264H368Q379 264 379 275V277Q379 288 390 288H890Q902 288 902 301V308',
  'caddy-vm2-api2': 'M1082 278V280Q1082 293 1069 293H944Q932 293 932 305V308',
  'caddy-vm2-api1': 'M1010 262H808Q797 262 797 273V285Q797 298 784 298H543Q532 298 532 308',
  'api1-router1': 'M518 375V405',
  'router1-node1': 'M518 472V502',
  'api2-router2': 'M918 375V405',
  'router2-node2': 'M918 472V502',
  'mysql-sync-1-3': 'M443 520H193',
  'mysql-sync-1-2': 'M518 572V576Q518 584 526 584H910Q918 584 918 576V572',
  'worker1-minio1': 'M682 375V405',
  'worker2-minio2': 'M1082 375V405',
  'minio-repl': 'M682 475V477Q682 489 694 489H1070Q1082 489 1082 477V475',
  'worker1-routera': 'M754 339H766Q778 339 778 351V589Q778 601 766 601H338Q325 601 325 614V646',
  'worker1-routerb': 'M754 355H757Q767 355 767 365V579Q767 593 781 593H862Q875 593 875 606V646',
  'worker2-routera': 'M1154 338H1168Q1180 338 1180 350V593Q1180 605 1168 605H494Q480 605 480 619V646',
  'worker2-routerb': 'M1154 351H1159Q1170 351 1170 362V577Q1170 589 1158 589H1014Q1002 589 1002 601V646',
  'mon-master-vm1': 'M354 554H384Q394 554 394 564V588Q394 598 404 598H709Q719 598 719 588V572',
  'mon-vm1-vm2': 'M754 550H780Q791 550 791 561V567Q791 578 802 578H1102Q1113 578 1113 572',
  'mysql-sync-2-3': 'M118 572V584Q118 593 127 593H886Q898 593 898 581V572',
  'mon-master-vm2': 'M282 572V589Q282 605 298 605H1131Q1144 605 1144 592V572',
};
