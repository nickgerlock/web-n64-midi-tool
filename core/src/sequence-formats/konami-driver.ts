/**
 * How the sound driver of a ROM reads command 0xDC of a Konami sequence. The number of argument bytes is different in /slop
 * different versions of the driver, and the data of a sequence cannot always show it (see findDcRule). /slop
 * - `fixed`: 0xDC always has `size` argument bytes. /slop
 * - `subCommands`: the first argument byte is a sub-command. `sizes` gives the number of argument bytes, with the /slop
 *   sub-command byte, of each sub-command whose code we read. /slop
 */
export type DcRule =
  | { kind: 'fixed'; size: number }
  | { kind: 'subCommands'; sizes: Readonly<Record<number, number>> };

/** The machine code of a 0xDC handler that we read, and what it tells. /slop */
interface KnownHandler {
  /** The game and the ROM offset where we read the code. /slop */
  source: string;
  code: readonly number[];
}

/**
 * The 0xDC handlers that we read in the driver code. Each comment is the instruction of the word. In the comments, a /slop
 * branch target is a ROM offset, and a target of j or jal is the RAM address without its highest bits. /slop
 */
const GOEMONS_GREAT_ADVENTURE: KnownHandler = {
  source: "Goemon's Great Adventure (U), ROM 0xE2F0",
  // It reads 1 byte: lbu a0, then the read position moves by 1 (addiu t6,v1,1). /slop
  code: [
    0x3c05800c, // lui a1,0x800c
    0x24a53628, // addiu a1,a1,13864
    0x8ca30000, // lw v1,0(a1)
    0x240100ff, // li at,255
    0x3c02800c, // lui v0,0x800c
    0x90640000, // lbu a0,0(v1)
    0x246e0001, // addiu t6,v1,1
    0xacae0000, // sw t6,0(a1)
    0x14810007, // bne a0,at,0xe330
    0x2442362c, // addiu v0,v0,13868
    0x3c02800c, // lui v0,0x800c
    0x2442362c, // addiu v0,v0,13868
    0x8c580000, // lw t8,0(v0)
    0x240f0001, // li t7,1
    0x03e00008, // jr ra
    0xa30f00d6, // sb t7,214(t8)
    0x8c590000, // lw t9,0(v0)
    0x24880001, // addiu t0,a0,1
    0xa32000d6, // sb zero,214(t9)
    0x8c490000, // lw t1,0(v0)
    0xa52800d8, // sh t0,216(t1)
    0x03e00008, // jr ra
    0x00000000, // nop
  ],
};

const HYBRID_HEAVEN: KnownHandler = {
  source: 'Hybrid Heaven (U), ROM 0x25884',
  // It reads 2 bytes: lbu v0 and lbu a0, and the read position moves by 1 two times. /slop
  code: [
    0x3c05800d, // lui a1,0x800d
    0x24a5bda0, // addiu a1,a1,-16992
    0x8ca30000, // lw v1,0(a1)
    0x3c18800d, // lui t8,0x800d
    0x2718bda8, // addiu t8,t8,-16984
    0x90620000, // lbu v0,0(v1)
    0x246e0001, // addiu t6,v1,1
    0xacae0000, // sw t6,0(a1)
    0x91c40000, // lbu a0,0(t6)
    0x25cf0001, // addiu t7,t6,1
    0x10400010, // beqz v0,0x258f0
    0xacaf0000, // sw t7,0(a1)
    0x00582821, // addu a1,v0,t8
    0x90a6ffff, // lbu a2,-1(a1)
    0x00401825, // move v1,v0
    0x10c0000b, // beqz a2,0x258f0
    0x00000000, // nop
    0x10800006, // beqz a0,0x258e4
    0x3c01800d, // lui at,0x800d
    0x3c01800d, // lui at,0x800d
    0x00220821, // addu at,at,v0
    0x245900f0, // addiu t9,v0,240
    0x03e00008, // jr ra
    0xa039bdaf, // sb t9,-16977(at)
    0x00230821, // addu at,at,v1
    0xa026bdaf, // sb a2,-16977(at)
    0xa0a0ffff, // sb zero,-1(a1)
    0x03e00008, // jr ra
    0x00000000, // nop
  ],
};

/** This handler reads the sub-command byte, then jumps to the handler of the sub-command through a table. /slop */
const TRACK_AND_FIELD_2000: KnownHandler = {
  source: 'International Track & Field 2000 (U), ROM 0x11BB8',
  code: [
    0x27bdffe0, // addiu sp,sp,-32
    0x3c058006, // lui a1,0x8006
    0x24a5f060, // addiu a1,a1,-4000
    0xafbf001c, // sw ra,28(sp)
    0xafb20018, // sw s2,24(sp)
    0xafb10014, // sw s1,20(sp)
    0xafb00010, // sw s0,16(sp)
    0x8ca30000, // lw v1,0(a1)
    0x90620000, // lbu v0,0(v1)
    0x24630001, // addiu v1,v1,1
    0x304400ff, // andi a0,v0,0xff
    0x2c820016, // sltiu v0,a0,22
    0x10400279, // beqz v0,0x125d0
    0xaca30000, // sw v1,0(a1)
    0x00041080, // sll v0,a0,0x2
    0x3c018006, // lui at,0x8006
    0x00220821, // addu at,at,v0
    0x8c22c2a8, // lw v0,-15704(at)
    0x00400008, // jr v0
    0x00000000, // nop
  ],
};

const TRACK_AND_FIELD_2000_SUB_COMMAND_0D: KnownHandler = {
  source: 'International Track & Field 2000 (U), ROM 0x1226C',
  // It reads 1 byte (lbu a0). All paths then go to ROM 0x1232C, where the read position moves by 1 more. With the /slop
  // sub-command byte, 0xDC 0x0D has 3 argument bytes. /slop
  code: [
    0x3c028006, // lui v0,0x8006
    0x2442f060, // addiu v0,v0,-4000
    0x8c430000, // lw v1,0(v0)
    0x90640000, // lbu a0,0(v1)
    0x24630001, // addiu v1,v1,1
    0x30840003, // andi a0,a0,0x3
    0x10800018, // beqz a0,0x122e8
    0xac430000, // sw v1,0(v0)
    0x24050001, // li a1,1
    0x1485000b, // bne a0,a1,0x122c0
    0x00000000, // nop
    0x3c048006, // lui a0,0x8006
    0x8c84f074, // lw a0,-3980(a0)
    0x3c038006, // lui v1,0x8006
    0x9063f008, // lbu v1,-4088(v1)
    0x90820003, // lbu v0,3(a0)
    0x0043102b, // sltu v0,v0,v1
    0x5440001e, // bnezl v0,0x1232c
    0xa08000dd, // sb zero,221(a0)
    0x080045cb, // j 0x1172c
    0xa08500dd, // sb a1,221(a0)
    0x3c048006, // lui a0,0x8006
    0x8c84f074, // lw a0,-3980(a0)
    0x3c028006, // lui v0,0x8006
    0x9042f008, // lbu v0,-4088(v0)
    0x90830003, // lbu v1,3(a0)
    0x0043102b, // sltu v0,v0,v1
    0x50400014, // beqzl v0,0x1232c
    0xa08500dd, // sb a1,221(a0)
    0x080045cb, // j 0x1172c
    0xa08000dd, // sb zero,221(a0)
    0x3c028006, // lui v0,0x8006
    0x8c42f074, // lw v0,-3980(v0)
    0x3c038006, // lui v1,0x8006
    0x9063f008, // lbu v1,-4088(v1)
    0x90420003, // lbu v0,3(v0)
    0x10620004, // beq v1,v0,0x12310
    0x2403000f, // li v1,15
    0x24020001, // li v0,1
    0x3c018006, // lui at,0x8006
    0xa022efa8, // sb v0,-4184(at)
    0x24020d5c, // li v0,3420
    0x3c018034, // lui at,0x8034
    0x00220821, // addu at,at,v0
    0xa020216d, // sb zero,8557(at)
    0x2463ffff, // addiu v1,v1,-1
    0x0461fffb, // bgez v1,0x12314
    0x2442ff1c, // addiu v0,v0,-228
    0x3c038006, // lui v1,0x8006
    0x2463f060, // addiu v1,v1,-4000
    0x8c620000, // lw v0,0(v1)
    0x24420001, // addiu v0,v0,1
    0x08004676, // j 0x119d8
    0xac620000, // sw v0,0(v1)
  ],
};

/**
 * Finds the 0xDC handler of the sound driver in the code of a ROM, and gives its rule. Gives undefined if no known /slop
 * handler is in the ROM, or if more than one rule matches. Then the size of 0xDC is not known. /slop
 *
 * The data of a sequence cannot decide the size. In about two thirds of the songs with 0xDC of our test games, more /slop
 * than one size reads all tracks to their ends, and a wrong size can change many notes. So the size comes from the /slop
 * code of the driver: the ROM must contain a handler that we read. Games with the same driver version (for example /slop
 * other regions) contain the same code at other addresses, so the search does not compare the parts of instructions /slop
 * that hold addresses (see codeMask). A known handler has 20 or more instructions, so a match by chance is not possible. /slop
 */
export function findDcRule(rom: Uint8Array): DcRule | undefined {
  const rules: DcRule[] = [];
  if (contains(rom, GOEMONS_GREAT_ADVENTURE)) rules.push({ kind: 'fixed', size: 1 });
  if (contains(rom, HYBRID_HEAVEN)) rules.push({ kind: 'fixed', size: 2 });
  if (contains(rom, TRACK_AND_FIELD_2000)) {
    const sizes: Record<number, number> = {};
    if (contains(rom, TRACK_AND_FIELD_2000_SUB_COMMAND_0D)) sizes[0x0d] = 3;
    rules.push({ kind: 'subCommands', sizes });
  }
  return rules.length === 1 ? rules[0] : undefined;
}

/** The number of argument bytes of a 0xDC command, or undefined if the rule does not give it. /slop */
export function dcArgumentSize(rule: DcRule | undefined, subCommand: number | undefined): number | undefined {
  if (!rule) return undefined;
  if (rule.kind === 'fixed') return rule.size;
  return subCommand === undefined ? undefined : rule.sizes[subCommand];
}

/** True if the code of `handler` is at a 4-byte aligned position of `rom`, with codeMask. /slop */
function contains(rom: Uint8Array, handler: KnownHandler): boolean {
  const { code } = handler;
  const mask = codeMask(code);
  const view = new DataView(rom.buffer, rom.byteOffset, rom.byteLength);
  for (let position = 0; position + code.length * 4 <= rom.length; position += 4) {
    let index = 0;
    while (index < code.length && ((view.getUint32(position + index * 4) ^ code[index]!) & mask[index]!) === 0) index++;
    if (index === code.length) return true;
  }
  return false;
}

const OPCODE_SPECIAL = 0x00;
const OPCODE_J = 0x02;
const OPCODE_JAL = 0x03;
const OPCODE_ADDIU = 0x09;
const OPCODE_LUI = 0x0f;
const FUNCTION_ADDU = 0x21;
const IMMEDIATE = 0xffff;

/**
 * Gives, for each instruction of `code`, the bits that a match must have the same. It does not compare: /slop
 * - the target of j and jal, /slop
 * - the immediate of lui (the high half of an address), /slop
 * - the immediate of an instruction that adds to an address register: a register that lui set, or that an addiu or /slop
 *   an addu made from one. /slop
 * All other bits must be the same, for example the number of bytes that the read position moves. /slop
 */
function codeMask(code: readonly number[]): number[] {
  const addresses = new Set<number>();
  return code.map((word) => {
    const opcode = word >>> 26;
    const source = (word >>> 21) & 0x1f;
    const target = (word >>> 16) & 0x1f;
    if (opcode === OPCODE_J || opcode === OPCODE_JAL) return 0xfc000000;
    if (opcode === OPCODE_LUI) {
      addresses.add(target);
      return ~IMMEDIATE >>> 0;
    }
    if (opcode === OPCODE_SPECIAL) {
      const destination = (word >>> 11) & 0x1f;
      const fromAddress = addresses.has(source) || addresses.has(target);
      if ((word & 0x3f) === FUNCTION_ADDU && fromAddress) addresses.add(destination);
      else addresses.delete(destination);
      return 0xffffffff;
    }
    const masked = addresses.has(source);
    // An addiu from an address gives an address. Other instructions with a target register write a value to it. /slop
    if (opcode === OPCODE_ADDIU && masked) addresses.add(target);
    else if (writesTarget(opcode)) addresses.delete(target);
    return masked ? ~IMMEDIATE >>> 0 : 0xffffffff;
  });
}

/** True for the I-type instructions that write their target register: arithmetic, logic and loads. /slop */
function writesTarget(opcode: number): boolean {
  return (opcode >= 0x08 && opcode <= 0x0e) || (opcode >= 0x20 && opcode <= 0x27);
}
