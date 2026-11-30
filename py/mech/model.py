"""The rover's physics for MuJoCo, from the chassis spec (src/tools/chassis.ts ChassisSpec).

The same linear DC motor model as src/mechanics/model.ts motorAt (output shaft: R = ratedV / stallA, kt = stall
torque / stall current, ke = ratedV / no-load speed), the cell's voltage sagging under load, and the rover as one
chassis body (the design's mass and centre of mass, minus the wheels and caster) on two driven wheels and a caster.
World frame: x forward at the start, z up, metres. The chassis body's origin sits on the axle line, at the wheel
centres' height.
"""

import math
import re
import xml.etree.ElementTree as ET

import mujoco

# Older specs without wheelMassG / casterMassG: the Pololu 60 × 8 mm wheel and the 25 mm caster (catalog/mechanics.json).
WHEEL_MASS_G = 11.3
CASTER_MASS_G = 33.0


class UnsafeSpec(ValueError):
    """A spec (or course) value that can't go into the MJCF: not a finite number, a name off the allowlist, or a file."""


def num(v, what):
    """`v` as a float, refused unless it is a finite JSON number (never a string, a bool or null): every value from
    spec.json reaches the MJCF through this, so nothing from a design's files is ever pasted into the XML as text."""
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
        raise UnsafeSpec(f"{what} must be a finite number, not {v!r}"[:200])
    return float(v)


# Names in the MJCF: plain identifiers only. No element may name a file: MuJoCo would read it from this machine
# (Studio's server runs anyone's public design), so include, file= and the asset folders are refused outright.
NAME = re.compile(r"^[A-Za-z_][A-Za-z0-9_-]{0,63}$")
FILE_TAGS = {"include"}
FILE_ATTRS = {"file", "meshdir", "texturedir", "assetdir", "filename", "content_type"}


def safe_mjcf(xml):
    """The MJCF as built, checked: it parses, names are plain, and nothing in it names a file."""
    try:
        root = ET.fromstring(xml)
    except ET.ParseError as e:
        raise UnsafeSpec(f"the model's XML does not parse: {e}") from None
    for el in root.iter():
        if el.tag in FILE_TAGS:
            raise UnsafeSpec(f"<{el.tag}> is not allowed in the model")
        bad = FILE_ATTRS & set(el.attrib)
        if bad:
            raise UnsafeSpec(f"<{el.tag} {sorted(bad)[0]}=…> names a file: not allowed in the model")
        for k in ("name", "joint", "mesh", "material", "class"):
            if k in el.attrib and not NAME.match(el.attrib[k]):
                raise UnsafeSpec(f"<{el.tag} {k}={el.attrib[k]!r}> is not a plain name"[:200])
    return xml


def motor_torque(motor, volts, duty, omega):
    """Output-shaft torque (N·m) and current (A) at supply `volts`, PWM `duty` (−1…1) and shaft speed `omega` (rad/s)."""
    r = motor["ratedV"] / motor["stallA"]
    kt = motor["stallTorqueNm"] / motor["stallA"]
    ke = motor["ratedV"] / (motor["noLoadRpm"] * 2 * math.pi / 60)
    current = (volts * duty - ke * omega) / r
    return kt * current, abs(current)


def battery_volts(pack, soc, current_a, internal_ohm):
    """Terminal voltage: open-circuit voltage linear from cut-off (empty) to full (an estimate), minus I·R."""
    ocv = pack["cutoffV"] + (pack["fullV"] - pack["cutoffV"]) * max(0.0, min(1.0, soc))
    return ocv - current_a * internal_ohm


def build_model(spec, course_xml=""):
    """The MjModel of the rover (and an optional course: extra worldbody XML) from a chassis spec."""
    d = spec["drive"]
    p = spec["plate"]
    mm = 0.001
    r = num(d["wheelDiameterMm"], "drive.wheelDiameterMm") / 2 * mm
    ww = num(d["wheelWidthMm"], "drive.wheelWidthMm") * mm
    track = num(d["trackMm"], "drive.trackMm") * mm
    axle_mm = num(d["axleXMm"], "drive.axleXMm")
    axle_x = axle_mm * mm
    caster_x = (axle_mm - num(d["wheelbaseMm"], "drive.wheelbaseMm")) * mm  # a skid-steer rover's rear axle stands here
    skid = d.get("kind") == "skid4"
    caster_r = r if skid else num(spec["caster"]["wheelMm"], "caster.wheelMm") / 2 * mm
    total = num(spec["massG"], "massG") / 1000
    wheel_kg = num(spec.get("wheelMassG", WHEEL_MASS_G), "wheelMassG") / 1000
    caster_kg = num(spec.get("casterMassG", CASTER_MASS_G), "casterMassG") / 1000
    if skid:
        caster_kg = 2 * wheel_kg  # the rear wheels, where the caster would be
    body_mass = max(0.01, total - 2 * wheel_kg - caster_kg)
    # The spec's centre of mass is the whole rover's: the body's own is what is left once the wheels and caster
    # (at their axles, in the spec's frame with z from the floor) are taken out, so the whole balances where the checks say.
    com_spec = spec["com"]
    if not isinstance(com_spec, list) or len(com_spec) != 3:
        raise UnsafeSpec("com must be three numbers")
    whole = [num(c, "com") * mm for c in com_spec]
    parts = [(2 * wheel_kg, [axle_x, 0.0, r]), (caster_kg, [caster_x, 0.0, caster_r])]  # skid: the rear pair at the rear axle
    com = [(whole[i] * total - sum(m * at[i] for m, at in parts)) / body_mass for i in range(3)]
    mu = num(spec["estimates"]["floorMu"], "estimates.floorMu")
    caster_mu = num(spec["estimates"].get("casterMu", 0.02), "estimates.casterMu")  # older specs: the value the estimate has
    L, W, t = num(p["lengthMm"], "plate.lengthMm") * mm, num(p["widthMm"], "plate.widthMm") * mm, num(p["thicknessMm"], "plate.thicknessMm") * mm
    plate_z = num(p["clearanceMm"], "plate.clearanceMm") * mm + t / 2 - r  # relative to the axle line
    # Inertia: the body mass spread over the plate's box (an estimate; the solver only needs it plausible).
    ixx = body_mass * (W * W + 0.03 ** 2) / 12
    iyy = body_mass * (L * L + 0.03 ** 2) / 12
    izz = body_mass * (L * L + W * W) / 12
    s = spec["sensor"]
    # The chassis body's frame: x from the plate's centre (as the spec), z from the axle line.
    tof = [num(s["xMm"], "sensor.xMm") * mm, num(s["yMm"], "sensor.yMm") * mm, num(s["zMm"], "sensor.zMm") * mm - r]
    # A skid-steer rover (drive kind "skid4"): a second driven axle wheelbaseMm behind, no caster. The wheels' contact
    # friction is isotropic, so turning in place scrubs them sideways as model.ts skidTurn assumes.
    if skid:
        rear_wheels = "".join(
            f'<body name="wheel_{side}_rear" pos="{caster_x} {y} 0"><joint name="{side}_rear" type="hinge" axis="0 1 0" damping="0.0001"/>'
            f'<geom type="cylinder" size="{r} {ww / 2}" euler="90 0 0" mass="{wheel_kg}"/></body>'
            for side, y in (("left", track / 2), ("right", -track / 2))
        )
        rear_motors = '<motor name="m_left_rear" joint="left_rear" gear="1" ctrllimited="false"/><motor name="m_right_rear" joint="right_rear" gear="1" ctrllimited="false"/>'
        caster_body = ""
    else:
        rear_wheels = rear_motors = ""
        caster_body = (
            f'<body name="caster" pos="{caster_x} 0 {caster_r - r}">'
            f'<geom type="sphere" size="{caster_r}" mass="{caster_kg}" friction="{caster_mu} 0.001 0.0001" priority="1"/></body>'
        )
    xml = f"""
<mujoco model="rover">
  <option timestep="0.001" gravity="0 0 -9.81" integrator="implicitfast"/>
  <default><geom condim="3" friction="{mu} 0.005 0.0001"/></default>
  <worldbody>
    <geom name="floor" type="plane" size="10 10 0.1"/>
    {course_xml}
    <body name="chassis" pos="0 0 {r + 0.002}">
      <freejoint name="root"/>
      <inertial pos="{com[0]} {com[1]} {com[2] - r}" mass="{body_mass}" diaginertia="{ixx} {iyy} {izz}"/>
      <geom name="plate" type="box" pos="0 0 {plate_z}" size="{L / 2} {W / 2} {t / 2}" mass="0" contype="1" conaffinity="1"/>
      <site name="tof" pos="{tof[0]} {tof[1]} {tof[2]}" size="0.003"/>
      <body name="wheel_left" pos="{axle_x} {track / 2} 0">
        <joint name="left" type="hinge" axis="0 1 0" damping="0.0001"/>
        <geom type="cylinder" size="{r} {ww / 2}" euler="90 0 0" mass="{wheel_kg}"/>
      </body>
      <body name="wheel_right" pos="{axle_x} {-track / 2} 0">
        <joint name="right" type="hinge" axis="0 1 0" damping="0.0001"/>
        <geom type="cylinder" size="{r} {ww / 2}" euler="90 0 0" mass="{wheel_kg}"/>
      </body>
      {rear_wheels}
      <!-- The caster slides at its own casterMu, 0.02 (a swivel wheel's rolling drag; src/mechanics/estimates.ts, which
           the firmware's stop distance and the checks brake with too): priority makes its friction the contact's.
           Without it MuJoCo takes the larger of the pair, the floor's mu, and the caster dragged like a skid (rover-pi,
           15 Nov: 1 N of drag held a 395 g rover to 0.2 m/s at the duty that gives 0.3 m/s). -->
      {caster_body}
    </body>
  </worldbody>
  <actuator>
    <motor name="m_left" joint="left" gear="1" ctrllimited="false"/>
    <motor name="m_right" joint="right" gear="1" ctrllimited="false"/>
    {rear_motors}
  </actuator>
</mujoco>"""
    return mujoco.MjModel.from_xml_string(safe_mjcf(xml))
