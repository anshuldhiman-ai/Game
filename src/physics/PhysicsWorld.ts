import RAPIER from '@dimforge/rapier3d-compat';
import { PED_GROUPS, PLAYER_GROUPS, STATIC_GROUPS } from './VehiclePhysics';

export class PhysicsWorld {
  public readonly world: RAPIER.World;

  private constructor(world: RAPIER.World) {
    this.world = world;
  }

  public static async create(): Promise<PhysicsWorld> {
    await RAPIER.init();
    // Standard gravity. The integrator runs at a fixed 1/60 s step, so this
    // is the same 9.81 m/s^2 real objects fall at.
    const world = new RAPIER.World({ x: 0.0, y: -9.81, z: 0.0 });
    // A few extra solver iterations: vehicles carry stacked contacts
    // (four suspension rays plus the chassis), so this keeps them from
    // sinking into the road under load.
    world.numSolverIterations = 8;
    // Rapier caps linear speed at 400 normalized length units. Raising the
    // length unit gives the hypercar room to reach 2000 km/h without bypassing
    // the solver; extra CCD substeps preserve fast vehicle contacts.
    world.integrationParameters.lengthUnit = 1.5;
    world.integrationParameters.maxCcdSubsteps = 4;
    const pw = new PhysicsWorld(world);

    // Ground slab (expanded 1100 x 1100 half-extents covering main world + Yas Marina Circuit)
    const groundDesc = RAPIER.RigidBodyDesc.fixed().setTranslation(0, -0.5, 0);
    const groundBody = world.createRigidBody(groundDesc);
    const groundCol = RAPIER.ColliderDesc.cuboid(1100, 0.5, 1100)
      .setFriction(1.0)
      .setCollisionGroups(STATIC_GROUPS);
    world.createCollider(groundCol, groundBody);

    // 2 km Airport Speed Test Track ground slab (x = 135, z = -10..2050) + connector
    const stripBody = world.createRigidBody(
      RAPIER.RigidBodyDesc.fixed().setTranslation(135, -0.5, 1020),
    );
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(20, 0.5, 1040).setFriction(1.0).setCollisionGroups(STATIC_GROUPS),
      stripBody,
    );
    const connBody = world.createRigidBody(
      RAPIER.RigidBodyDesc.fixed().setTranslation(104, -0.5, 14),
    );
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(24, 0.5, 12).setFriction(1.0).setCollisionGroups(STATIC_GROUPS),
      connBody,
    );

    return pw;
  }

  public addStaticBox(cx: number, cy: number, cz: number, sx: number, sy: number, sz: number): RAPIER.RigidBody {
    const bodyDesc = RAPIER.RigidBodyDesc.fixed().setTranslation(cx, cy, cz);
    const body = this.world.createRigidBody(bodyDesc);
    const colDesc = RAPIER.ColliderDesc.cuboid(sx / 2, sy / 2, sz / 2)
      .setFriction(0.7)
      .setCollisionGroups(STATIC_GROUPS);
    this.world.createCollider(colDesc, body);
    return body;
  }

  public addKinematicBox(cx: number, cy: number, cz: number, sx: number, sy: number, sz: number): RAPIER.RigidBody {
    const bodyDesc = RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(cx, cy, cz);
    const body = this.world.createRigidBody(bodyDesc);
    const colDesc = RAPIER.ColliderDesc.cuboid(sx / 2, sy / 2, sz / 2)
      .setFriction(0.8)
      .setCollisionGroups(STATIC_GROUPS);
    this.world.createCollider(colDesc, body);
    return body;
  }

  /** A static box that is also rotated about Y — used for angled walls. */
  public addStaticBoxYaw(
    cx: number,
    cy: number,
    cz: number,
    sx: number,
    sy: number,
    sz: number,
    yaw: number,
  ): RAPIER.RigidBody {
    const half = yaw / 2;
    const q = { x: 0, y: Math.sin(half), z: 0, w: Math.cos(half) };
    const bodyDesc = RAPIER.RigidBodyDesc.fixed().setTranslation(cx, cy, cz).setRotation(q);
    const body = this.world.createRigidBody(bodyDesc);
    const colDesc = RAPIER.ColliderDesc.cuboid(sx / 2, sy / 2, sz / 2)
      .setFriction(0.7)
      .setCollisionGroups(STATIC_GROUPS);
    this.world.createCollider(colDesc, body);
    return body;
  }

  /** A static box tilted about X — used for drivable flyover ramps along Z. */
  public addStaticBoxPitch(
    cx: number,
    cy: number,
    cz: number,
    sx: number,
    sy: number,
    sz: number,
    pitch: number,
  ): void {
    const half = pitch / 2;
    const q = { x: Math.sin(half), y: 0, z: 0, w: Math.cos(half) };
    const bodyDesc = RAPIER.RigidBodyDesc.fixed().setTranslation(cx, cy, cz).setRotation(q);
    const body = this.world.createRigidBody(bodyDesc);
    const colDesc = RAPIER.ColliderDesc.cuboid(sx / 2, sy / 2, sz / 2)
      .setFriction(1.0)
      .setCollisionGroups(STATIC_GROUPS);
    this.world.createCollider(colDesc, body);
  }

  /** A free-standing cylinder — trees, poles, pillars. Rolls cars off cleanly. */
  public addStaticCylinder(
    cx: number,
    cy: number,
    cz: number,
    radius: number,
    height: number,
  ): void {
    const bodyDesc = RAPIER.RigidBodyDesc.fixed().setTranslation(cx, cy, cz);
    const body = this.world.createRigidBody(bodyDesc);
    const colDesc = RAPIER.ColliderDesc.cylinder(height / 2, radius)
      .setFriction(0.7)
      .setCollisionGroups(STATIC_GROUPS);
    this.world.createCollider(colDesc, body);
  }

  public createCharacterController(): {
    body: RAPIER.RigidBody;
    collider: RAPIER.Collider;
    controller: RAPIER.KinematicCharacterController;
  } {
    const bodyDesc = RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(3.2, 1.0, 22);
    const body = this.world.createRigidBody(bodyDesc);
    const colDesc = RAPIER.ColliderDesc.capsule(0.5, 0.35).setCollisionGroups(PLAYER_GROUPS);
    const collider = this.world.createCollider(colDesc, body);

    const controller = this.world.createCharacterController(0.03);
    controller.enableAutostep(0.55, 0.25, true);
    controller.enableSnapToGround(0.3);
    controller.setApplyImpulsesToDynamicBodies(true);

    return { body, collider, controller };
  }

  /**
   * A light dynamic capsule for a pedestrian.
   *
   * Deliberately dynamic rather than kinematic: a 70 kg body hit by a 1.5 t car
   * gets bowled out of the way (which is what stops the car passing through
   * them) while the car barely loses momentum, exactly as it should.
   */
  public createPedestrianBody(
    x: number,
    y: number,
    z: number,
    mass = 70,
  ): { body: RAPIER.RigidBody; collider: RAPIER.Collider } {
    const bodyDesc = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(x, y, z)
      .setLinearDamping(0.35)
      // Heavy angular damping so a knocked-over pedestrian lands and stays
      // down instead of spinning like a top.
      .setAngularDamping(4.5)
      .setCcdEnabled(true);
    const body = this.world.createRigidBody(bodyDesc);
    const colDesc = RAPIER.ColliderDesc.capsule(0.42, 0.24)
      .setMass(mass)
      .setFriction(0.85)
      .setRestitution(0.05)
      .setCollisionGroups(PED_GROUPS);
    const collider = this.world.createCollider(colDesc, body);
    return { body, collider };
  }

  /** Cast a ray ignoring a specific collider (e.g., player/vehicle) to stop camera clipping into walls */
  public castCameraRay(
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    maxDist: number,
    excludeCollider?: RAPIER.Collider,
  ): number | null {
    const ray = new RAPIER.Ray({ x: ox, y: oy, z: oz }, { x: dx, y: dy, z: dz });
    const hit = this.world.castRay(ray, maxDist, true, undefined, undefined, excludeCollider);
    return hit ? hit.timeOfImpact : null;
  }

  public step(fixedDt: number): void {
    this.world.timestep = fixedDt;
    this.world.step();
  }
}

export { RAPIER };
