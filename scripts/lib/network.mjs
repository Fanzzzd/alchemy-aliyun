// Working copies of Virtual Private Cloud, the security groups of Elastic Compute Service,
// KVStore and Alibaba Cloud DNS, for services.mjs.
// They follow the documentation in official.mjs, answer with the error codes it has, and
// share no code with src/.

/** The tags in the parameters of a request. @param {Record<string, string>} form */
const tagsOf = (form) => {
  const tags = [];
  for (let n = 1; form[`Tag.${n}.Key`] !== undefined; n++)
    tags.push({ Key: form[`Tag.${n}.Key`], Value: form[`Tag.${n}.Value`] ?? "" });
  return tags;
};
const isWithin = (names, form) => (row) =>
  names.every((name) => form[name] === undefined || form[name] === row[name]) &&
  tagsOf(form).every(({ Key, Value }) =>
    row.Tags?.some((tag) => tag.Key === Key && tag.Value === Value),
  );
const listOf = (text) => (text ? text.split(",") : []);
/** Set what a request has, and nothing that it leaves out. */
const assign = (row, form, names) => {
  for (const name of names) if (form[name] !== undefined) row[name] = form[name];
};

/**
 * @param {{
 *   settings: { pageSize: number, pendingReads: number, hiddenReads: number },
 *   next: (kind: string) => number,
 *   page: (rows: any[], at: { number: string, size: string }) => any[],
 *   refuse: (status: number, code: string) => never,
 * }} account What services.mjs shares with its services.
 */
export function emulateNetwork({ settings, next, page, refuse }) {
  /** Everything in Virtual Private Cloud, and the security groups, by its ID. */
  const net = new Map();
  /** The rules of each security group. */
  const rules = new Map();
  /** The instances of KVStore, by their ID. */
  const caches = new Map();
  /** The domains and the records of Alibaba Cloud DNS. */
  const domains = new Map(),
    dns = new Map();
  /** What was made with a token. Another request with it gets the same. */
  const tokens = new Map();

  /** Show a row in a state that does not last, for as many reads as the settings say. */
  const begin = (row, state) => {
    if (settings.pendingReads) row.pending = { state, reads: settings.pendingReads };
  };
  /** A row as a request sees it. One that is on its way out is gone after its last read. */
  const seen = (map, id) => {
    const row = map.get(id);
    if (!row?.pending) return row;
    const { state } = row.pending;
    if (--row.pending.reads <= 0) delete row.pending;
    if (!row.pending && row.leaves) map.delete(id);
    return { ...row, Status: state, InstanceStatus: state };
  };
  const remove = (map, id, state) => {
    const row = map.get(id);
    row.leaves = true;
    begin(row, state);
    if (!row.pending) map.delete(id);
  };
  /** One row that no other change is under way for. */
  const settled = (map, id, missing, busy) => {
    const row = map.get(id) ?? refuse(404, missing);
    return row.pending ? refuse(400, busy) : row;
  };
  const kindOf = (field) => [...net.values()].filter((row) => row[field] !== undefined);
  let operation = "";
  /** Do something once for each token of an operation. */
  const once = (token, act) => {
    const known = operation + " " + token;
    if (token && tokens.has(known)) return tokens.get(known);
    const answer = act();
    if (token) tokens.set(known, answer);
    return answer;
  };
  const paged = (rows, form, wrap) => ({
    TotalCount: rows.length,
    PageNumber: Number(form.PageNumber ?? 1),
    PageSize: Number(form.PageSize ?? 10),
    ...wrap(page(rows, { number: form.PageNumber ?? "1", size: form.PageSize ?? "10" })),
  });

  // Virtual Private Cloud ------------------------------------------------------------------
  const vpcOf = (id) => settled(net, id, "InvalidVpcId.NotFound", "IncorrectVpcStatus");
  const switchOf = (id) => settled(net, id, "InvalidVSwitchId.NotFound", "IncorrectVSwitchStatus");
  const eipOf = (id) => settled(net, id, "InvalidAllocationId.NotFound", "IncorrectEipStatus");
  const gatewayOf = (id) =>
    settled(net, id, "InvalidNatGatewayId.NotFound", "IncorrectStatus.NATGW");
  const addressesOf = (id) => kindOf("AllocationId").filter((eip) => eip.InstanceId === id);
  const entriesOf = (snatTableId) =>
    kindOf("SnatEntryId").filter((row) => row.SnatTableId === snatTableId);
  const isKind = (kind, row) =>
    ({
      Vpc: row.VpcName !== undefined,
      VSwitch: row.VSwitchName !== undefined,
      SecurityGroup: row.SecurityGroupName !== undefined,
      NatGateway: row.NatGatewayId !== undefined && row.SnatEntryId === undefined,
      RouteTable: row.RouteTableType !== undefined,
    })[kind];
  const inVpc = (kind, id) => [...net.values()].filter((r) => isKind(kind, r) && r.VpcId === id);
  /** The table that every VPC has, and the routes to its switches. Nobody can delete them. */
  const systemTable = (VpcId) => "vtb-system-" + VpcId;
  const tables = () => [
    ...[...net.values()]
      .filter((row) => isKind("Vpc", row))
      .map(({ VpcId }) => ({
        RouteTableId: systemTable(VpcId),
        VpcId,
        RouteTableName: "",
        Description: "",
        RouteTableType: "System",
        Status: "Available",
        VSwitchIds: [],
        Tags: [],
      })),
    ...[...net.values()].filter((row) => isKind("RouteTable", row)),
  ];
  const tableOf = (id) => {
    const row =
      tables().find((table) => table.RouteTableId === id) ??
      refuse(404, "InvalidRouteTableId.NotFound");
    return row.pending ? refuse(400, "IncorrectStatus.RouteTable") : row;
  };
  const customTable = (id, code) => {
    const table = tableOf(id);
    return table.RouteTableType === "System" ? refuse(400, code) : table;
  };
  const routesOf = (id) => [
    ...inVpc("VSwitch", tableOf(id).VpcId).map(({ VSwitchId, CidrBlock }) => ({
      RouteEntryId: "rte-system-" + VSwitchId,
      RouteTableId: id,
      DestinationCidrBlock: CidrBlock,
      RouteEntryName: "",
      Description: "",
      Type: "System",
      Status: "Available",
      NextHopType: "local",
      NextHopId: VSwitchId,
    })),
    ...kindOf("RouteEntryId").filter((row) => row.RouteTableId === id),
  ];
  const addRoute = (form) => {
    const RouteEntryId = "rte-" + next("route");
    const row = {
      RouteEntryId,
      RouteTableId: form.RouteTableId,
      DestinationCidrBlock: form.DestinationCidrBlock,
      RouteEntryName: form.RouteEntryName ?? "",
      Description: form.Description ?? "",
      Type: "Custom",
      Status: "Available",
      NextHopType: form.NextHopType ?? "Instance",
      NextHopId: form.NextHopId,
      ...(form.automatic ? { automatic: true } : {}),
    };
    net.set(RouteEntryId, row);
    begin(row, "Pending");
    return { RouteEntryId };
  };
  const checkSnat = ({ SnatTableId, SnatIp }) => {
    const gateway = kindOf("SnatTableIds").find((row) => row.SnatTableIds.includes(SnatTableId));
    if (!gateway) refuse(404, "InvalidSnatTableId.NotFound");
    if (gateway.pending) refuse(400, "IncorrectStatus.NATGW");
    const bound = addressesOf(gateway.NatGatewayId);
    for (const ip of listOf(SnatIp)) {
      const eip =
        bound.find((row) => row.IpAddress === ip) ?? refuse(404, "InvalidSnatIp.NotFound");
      if (eip.pending) refuse(400, "OperationUnsupported.EipInBinding");
    }
    return gateway;
  };
  const vpc = {
    CreateVpc: ({ ClientToken, CidrBlock, VpcName = "", Description = "" }) =>
      once(ClientToken, () => {
        const VpcId = "vpc-" + next("vpc");
        const row = { VpcId, VpcName, Description, CidrBlock, Status: "Available" };
        net.set(VpcId, row);
        begin(row, "Pending");
        return { VpcId };
      }),
    DescribeVpcs(form) {
      const rows = [...net.values()].filter(
        (r) => isKind("Vpc", r) && isWithin(["VpcId"], form)(r),
      );
      return paged(rows, form, (some) => ({
        Vpcs: { Vpc: some.map(({ VpcId }) => seen(net, VpcId)) },
      }));
    },
    ModifyVpcAttribute(form) {
      assign(vpcOf(form.VpcId), form, ["VpcName", "Description"]);
    },
    DeleteVpc({ VpcId }) {
      vpcOf(VpcId);
      for (const kind of ["VSwitch", "SecurityGroup", "NatGateway", "RouteTable"])
        if (inVpc(kind, VpcId).length) refuse(400, "DependencyViolation." + kind);
      remove(net, VpcId, "Deleting");
    },
    CreateVSwitch: ({ ClientToken, VSwitchName = "", Description = "", ...form }) =>
      once(ClientToken, () => {
        const { VpcId, ZoneId, CidrBlock } = form;
        vpcOf(VpcId);
        const VSwitchId = "vsw-" + next("vswitch");
        const row = { VSwitchId, VSwitchName, Description, VpcId, ZoneId, CidrBlock };
        net.set(VSwitchId, Object.assign(row, { Status: "Available" }));
        begin(row, "Pending");
        return { VSwitchId };
      }),
    DescribeVSwitches(form) {
      const filter = isWithin(["VpcId", "VSwitchId"], form);
      const rows = [...net.values()].filter((row) => isKind("VSwitch", row) && filter(row));
      return paged(rows, form, (some) => ({
        VSwitches: { VSwitch: some.map(({ VSwitchId }) => seen(net, VSwitchId)) },
      }));
    },
    ModifyVSwitchAttribute(form) {
      assign(switchOf(form.VSwitchId), form, ["VSwitchName", "Description"]);
    },
    DeleteVSwitch({ VSwitchId }) {
      const { VpcId } = switchOf(VSwitchId);
      if (inVpc("NatGateway", VpcId).some((row) => row.VSwitchId === VSwitchId))
        refuse(400, "DependencyViolation.EnhancedNatgw");
      if (inVpc("RouteTable", VpcId).some((row) => row.VSwitchIds.includes(VSwitchId)))
        refuse(400, "DependencyViolation.RouteTable");
      if (kindOf("SnatEntryId").some((row) => row.SourceVSwitchId === VSwitchId))
        refuse(400, "DependencyViolation.SnatEntry");
      if ([...caches.values()].some((row) => row.VSwitchId === VSwitchId))
        refuse(400, "DependencyViolation");
      remove(net, VSwitchId, "Deleting");
    },

    AllocateEipAddress: ({ ClientToken, ...form }) =>
      once(ClientToken, () => {
        const number = next("eip");
        const AllocationId = "eip-" + number;
        const row = {
          AllocationId,
          IpAddress: "198.51.100." + number,
          Name: form.Name ?? "",
          Description: form.Description ?? "",
          Status: "Available",
          Bandwidth: form.Bandwidth ?? "5",
          InternetChargeType: form.InternetChargeType ?? "PayByBandwidth",
          ISP: form.ISP ?? "BGP",
          ChargeType: form.InstanceChargeType ?? "PrePaid",
          InstanceId: "",
          InstanceType: "",
          ServiceManaged: 0,
          Tags: tagsOf(form),
        };
        net.set(AllocationId, row);
        begin(row, "Allocating");
        return { AllocationId, EipAddress: row.IpAddress };
      }),
    DescribeEipAddresses(form) {
      const rows = kindOf("AllocationId").filter(isWithin(["AllocationId"], form));
      return paged(rows, form, (some) => ({
        EipAddresses: {
          EipAddress: some.map(({ AllocationId }) => {
            const { Tags, ...row } = seen(net, AllocationId);
            return { ...row, Tags: { Tag: Tags } };
          }),
        },
      }));
    },
    ModifyEipAddressAttribute(form) {
      assign(eipOf(form.AllocationId), form, ["Name", "Description", "Bandwidth"]);
    },
    AssociateEipAddress: ({ ClientToken, AllocationId, InstanceId, InstanceType }) =>
      once(ClientToken, () => {
        const eip = eipOf(AllocationId);
        if (eip.InstanceId) refuse(400, "InvalidAssociation.Duplicated");
        if (InstanceType !== "Nat") refuse(400, "BindInstance.NotSupported");
        if (gatewayOf(InstanceId).NetworkType !== "internet")
          refuse(400, "BindInstance.NotSupported");
        Object.assign(eip, { InstanceId, InstanceType, Status: "InUse" });
        begin(eip, "Associating");
      }),
    UnassociateEipAddress: ({ ClientToken, AllocationId, InstanceId }) =>
      once(ClientToken, () => {
        const eip = eipOf(AllocationId);
        if (!eip.InstanceId) refuse(400, "IncorrectEipStatus");
        if (InstanceId && eip.InstanceId !== InstanceId)
          refuse(404, "InvalidBindInstance.NotFound");
        if (kindOf("SnatEntryId").some((row) => listOf(row.SnatIp).includes(eip.IpAddress)))
          refuse(400, "DependencyViolation.SnatEntry");
        Object.assign(eip, { InstanceId: "", InstanceType: "", Status: "Available" });
        begin(eip, "Unassociating");
      }),
    ReleaseEipAddress({ AllocationId }) {
      const eip = eipOf(AllocationId);
      if (eip.InstanceId) refuse(400, "IncorrectEipStatus");
      if (eip.ChargeType === "PrePaid") refuse(400, "Forbidden.ChargeTypeIsPrepaid");
      remove(net, AllocationId, "Releasing");
    },

    CreateNatGateway: ({ ClientToken, ...form }) =>
      once(ClientToken, () => {
        vpcOf(form.VpcId);
        if (switchOf(form.VSwitchId).VpcId !== form.VpcId) refuse(400, "InvalidVSWITCHID.NotFound");
        if (form.InternetChargeType !== "PayByLcu") refuse(400, "Forbidden.NatPayBySpec");
        if (form.NatType !== "Enhanced") refuse(400, "InvalidParameter.NatType");
        const number = next("nat");
        const NatGatewayId = "ngw-" + number;
        const NetworkType = form.NetworkType ?? "internet";
        const row = {
          NatGatewayId,
          VpcId: form.VpcId,
          VSwitchId: form.VSwitchId,
          Name: form.Name ?? "",
          Description: form.Description ?? "",
          Status: "Available",
          NatType: form.NatType,
          NetworkType,
          EipBindMode: NetworkType === "internet" ? (form.EipBindMode ?? "MULTI_BINDED") : "",
          InstanceChargeType: form.InstanceChargeType,
          SnatTableIds: ["stb-" + number],
          ForwardTableIds: ["ftb-" + number],
          PrivateIpAddress: "10.0.255." + number,
          Tags: tagsOf(form),
        };
        net.set(NatGatewayId, row);
        begin(row, "Creating");
        const everywhere = {
          RouteTableId: systemTable(form.VpcId),
          DestinationCidrBlock: "0.0.0.0/0",
        };
        const taken = routesOf(everywhere.RouteTableId).some(
          (route) => route.DestinationCidrBlock === everywhere.DestinationCidrBlock,
        );
        if (NetworkType === "internet" && !taken)
          addRoute({
            ...everywhere,
            NextHopType: "NatGateway",
            NextHopId: NatGatewayId,
            automatic: true,
          });
        return { NatGatewayId, SnatTableIds: { SnatTableId: row.SnatTableIds } };
      }),
    DescribeNatGateways(form) {
      const rows = kindOf("SnatTableIds").filter(isWithin(["NatGatewayId", "VpcId"], form));
      return paged(rows, form, (some) => ({
        NatGateways: {
          NatGateway: some.map(({ NatGatewayId }) => {
            const { Tags, VSwitchId, PrivateIpAddress, ...row } = seen(net, NatGatewayId);
            const creating = row.Status === "Creating";
            return {
              ...row,
              SnatTableIds: { SnatTableId: creating ? [] : row.SnatTableIds },
              ForwardTableIds: { ForwardTableId: creating ? [] : row.ForwardTableIds },
              NatGatewayPrivateInfo: {
                VswitchId: VSwitchId,
                ...(creating ? {} : { PrivateIpAddress }),
              },
              IpLists: {
                IpList: addressesOf(NatGatewayId).map((eip) => ({
                  AllocationId: eip.AllocationId,
                  IpAddress: eip.IpAddress,
                })),
              },
              // This list has names of its own for the parts of a tag.
              Tags: { Tag: Tags.map(({ Key, Value }) => ({ TagKey: Key, TagValue: Value })) },
            };
          }),
        },
      }));
    },
    ModifyNatGatewayAttribute(form) {
      const row = gatewayOf(form.NatGatewayId);
      if (form.EipBindMode !== undefined && row.EipBindMode === "NAT")
        refuse(400, "OperationDenied.EipBondTypeIsAlreadyNAT");
      if (form.EipBindMode !== undefined && form.EipBindMode !== "NAT")
        refuse(400, "InvalidParameter.EipBindMode");
      assign(row, form, ["Name", "Description", "EipBindMode"]);
      begin(row, "Modifying");
    },
    DeleteNatGateway({ NatGatewayId, Force }) {
      const row = gatewayOf(NatGatewayId);
      const routes = kindOf("RouteEntryId").filter((route) => route.NextHopId === NatGatewayId);
      const entries = entriesOf(row.SnatTableIds[0]);
      if (routes.some((route) => !route.automatic)) refuse(400, "DependencyViolation.RouterEntry");
      if (Force !== "true") {
        if (entries.length) refuse(400, "DependencyViolation.SnatEntry");
        if (addressesOf(NatGatewayId).length) refuse(400, "DependencyViolation.EIPS");
      }
      for (const { SnatEntryId } of entries) net.delete(SnatEntryId);
      for (const eip of addressesOf(NatGatewayId))
        Object.assign(eip, { InstanceId: "", InstanceType: "", Status: "Available" });
      for (const { RouteEntryId } of routes) net.delete(RouteEntryId);
      remove(net, NatGatewayId, "Deleting");
    },

    CreateSnatEntry: ({ ClientToken, ...form }) =>
      once(ClientToken, () => {
        const { NatGatewayId } = checkSnat(form);
        const { SnatTableId, SourceVSwitchId, SourceCIDR } = form;
        if ((SourceVSwitchId === undefined) === (SourceCIDR === undefined))
          refuse(400, "InvalidParameter");
        const source = SourceVSwitchId ? switchOf(SourceVSwitchId).CidrBlock : SourceCIDR;
        for (const other of entriesOf(SnatTableId)) {
          if (SourceVSwitchId && other.SourceVSwitchId === SourceVSwitchId)
            refuse(400, "Forbidden.SourceVSwitchId.Duplicated");
          if (other.SourceCIDR === source) refuse(400, "OperationUnsupported.CidrConflict");
        }
        const SnatEntryId = "snat-" + next("snat");
        const row = {
          SnatEntryId,
          SnatTableId,
          NatGatewayId,
          SnatEntryName: form.SnatEntryName ?? "",
          SourceVSwitchId: SourceVSwitchId ?? "",
          SourceCIDR: source,
          SnatIp: form.SnatIp,
          EipAffinity: form.EipAffinity ?? "0",
          Status: "Available",
        };
        net.set(SnatEntryId, row);
        begin(row, "Pending");
        return { SnatEntryId };
      }),
    DescribeSnatTableEntries(form) {
      if (
        form.SnatTableId &&
        !kindOf("SnatTableIds").some((row) => row.SnatTableIds.includes(form.SnatTableId))
      )
        refuse(404, "InvalidSnatTableId.NotFound");
      const rows = kindOf("SnatEntryId").filter(
        isWithin(["SnatTableId", "SnatEntryId", "SourceVSwitchId", "SourceCIDR"], form),
      );
      return paged(rows, form, (some) => ({
        SnatTableEntries: { SnatTableEntry: some.map((row) => seen(net, row.SnatEntryId)) },
      }));
    },
    ModifySnatEntry: ({ ClientToken, ...form }) =>
      once(ClientToken, () => {
        const row = settled(
          net,
          form.SnatEntryId,
          "InvalidSnatEntryId.NotFound",
          "IncorretSnatEntryStatus",
        );
        checkSnat({ SnatTableId: form.SnatTableId, SnatIp: form.SnatIp });
        assign(row, form, ["SnatIp", "SnatEntryName", "EipAffinity"]);
        begin(row, "Modifying");
      }),
    DeleteSnatEntry({ SnatEntryId }) {
      settled(net, SnatEntryId, "InvalidSnatEntryId.NotFound", "IncorretSnatEntryStatus");
      remove(net, SnatEntryId, "Deleting");
    },

    CreateRouteTable: ({ ClientToken, ...form }) =>
      once(ClientToken, () => {
        vpcOf(form.VpcId);
        const RouteTableId = "vtb-" + next("table");
        const row = {
          RouteTableId,
          VpcId: form.VpcId,
          RouteTableName: form.RouteTableName ?? "",
          Description: form.Description ?? "",
          RouteTableType: "Custom",
          Status: "Available",
          VSwitchIds: [],
          Tags: tagsOf(form),
        };
        net.set(RouteTableId, row);
        begin(row, "Pending");
        return { RouteTableId };
      }),
    DescribeRouteTableList(form) {
      const rows = tables().filter(isWithin(["RouteTableId", "VpcId"], form));
      return paged(rows, form, (some) => ({
        RouterTableList: {
          RouterTableListType: some.map((table) => {
            const { VSwitchIds, Tags, ...row } = seen(net, table.RouteTableId) ?? table;
            return { ...row, VSwitchIds: { VSwitchId: VSwitchIds }, Tags: { Tag: Tags } };
          }),
        },
      }));
    },
    ModifyRouteTableAttributes(form) {
      const row = customTable(form.RouteTableId, "IncorrectRouteTableType");
      assign(row, form, ["RouteTableName", "Description"]);
    },
    AssociateRouteTable: ({ ClientToken, RouteTableId, VSwitchId }) =>
      once(ClientToken, () => {
        const table = customTable(RouteTableId, "OperationDenied.SwitchToSystemRouteTable");
        const vswitch = switchOf(VSwitchId);
        if (vswitch.VpcId !== table.VpcId) refuse(400, "Forbidden.NotInSameVpc");
        if (tables().some((other) => other.VSwitchIds.includes(VSwitchId)))
          refuse(400, "Forbidden.VSwitchAlreadyAssociatedRouteTable");
        table.VSwitchIds.push(VSwitchId);
        begin(vswitch, "Pending");
      }),
    UnassociateRouteTable: ({ ClientToken, RouteTableId, VSwitchId }) =>
      once(ClientToken, () => {
        const table = customTable(RouteTableId, "OperationUnsupported.SystemRouteTable");
        const vswitch = switchOf(VSwitchId);
        if (!table.VSwitchIds.includes(VSwitchId))
          refuse(404, "OperationFailed.VSwitchNotAssociate");
        table.VSwitchIds = table.VSwitchIds.filter((id) => id !== VSwitchId);
        begin(vswitch, "Pending");
      }),
    DeleteRouteTable({ RouteTableId }) {
      const table = customTable(RouteTableId, "IncorrectRouteTableType");
      if (table.VSwitchIds.length) refuse(400, "IncorrectRouteTableStatus");
      if (routesOf(RouteTableId).some((route) => route.Type === "Custom"))
        refuse(400, "IncorrectRouteTableStatus.RouteEntryExist");
      remove(net, RouteTableId, "Deleting");
    },
    CreateRouteEntry: ({ ClientToken, ...form }) =>
      once(ClientToken, () => {
        const { RouteTableId, DestinationCidrBlock, NextHopType, NextHopId } = form;
        if (routesOf(RouteTableId).some((r) => r.DestinationCidrBlock === DestinationCidrBlock))
          refuse(400, "InvalidCIDRBlock.Duplicate");
        if (NextHopType === "NatGateway") gatewayOf(NextHopId);
        return addRoute(form);
      }),
    DescribeRouteEntryList(form) {
      const rows = routesOf(form.RouteTableId).filter(
        isWithin(["RouteEntryId", "DestinationCidrBlock"], form),
      );
      const start = Number(form.NextToken ?? 0);
      const limit = Math.min(Number(form.MaxResult ?? 50), settings.pageSize);
      const end = start + limit;
      return {
        RouteEntrys: {
          RouteEntry: rows.slice(start, end).map((route) => {
            const { NextHopType, NextHopId, ...row } = seen(net, route.RouteEntryId) ?? route;
            return { ...row, NextHops: { NextHop: [{ NextHopType, NextHopId, Enabled: 1 }] } };
          }),
        },
        ...(end < rows.length ? { NextToken: String(end) } : {}),
      };
    },
    ModifyRouteEntry(form) {
      const row = settled(
        net,
        form.RouteEntryId,
        "InvalidRouteEntryId.NotFound",
        "IncorrectRouteEntryStatus",
      );
      assign(row, form, ["RouteEntryName", "Description"]);
      begin(row, "Modifying");
    },
    DeleteRouteEntry({ RouteEntryId }) {
      settled(net, RouteEntryId, "InvalidRouteEntryId.NotFound", "IncorrcetRouteEntryStatus");
      remove(net, RouteEntryId, "Deleting");
    },
  };

  // Security groups ------------------------------------------------------------------------
  const groupOf = (id) => net.get(id) ?? refuse(404, "InvalidSecurityGroupId.NotFound");
  const isSameRule = (form) => (rule) =>
    ["PortRange", "IpProtocol", "SourceCidrIp"].every((name) => rule[name] === form[name]);
  const ecs = {
    CreateSecurityGroup: ({ ClientToken, SecurityGroupName = "", Description = "", VpcId }) =>
      once(ClientToken, () => {
        vpcOf(VpcId);
        const SecurityGroupId = "sg-" + next("group");
        net.set(SecurityGroupId, { SecurityGroupId, SecurityGroupName, Description, VpcId });
        return { SecurityGroupId };
      }),
    DescribeSecurityGroups(form) {
      const ids = JSON.parse(form.SecurityGroupIds ?? "null");
      const rows = [...net.values()].filter(
        (row) => isKind("SecurityGroup", row) && (!ids || ids.includes(row.SecurityGroupId)),
      );
      return paged(rows, form, (SecurityGroup) => ({ SecurityGroups: { SecurityGroup } }));
    },
    DescribeSecurityGroupAttribute({ SecurityGroupId }) {
      const { SecurityGroupName, VpcId } = groupOf(SecurityGroupId);
      const Permission = rules.get(SecurityGroupId) ?? [];
      return { SecurityGroupId, SecurityGroupName, VpcId, Permissions: { Permission } };
    },
    ModifySecurityGroupAttribute(form) {
      assign(groupOf(form.SecurityGroupId), form, ["SecurityGroupName", "Description"]);
    },
    DeleteSecurityGroup({ SecurityGroupId }) {
      groupOf(SecurityGroupId);
      net.delete(SecurityGroupId);
      rules.delete(SecurityGroupId);
    },
    AuthorizeSecurityGroup(form) {
      const current = rules.get(groupOf(form.SecurityGroupId).SecurityGroupId) ?? [];
      if (current.some(isSameRule(form))) refuse(400, "InvalidPermission.Duplicate");
      const Policy = form.Policy === "drop" ? "Drop" : "Accept";
      rules.set(form.SecurityGroupId, [...current, { ...form, Policy, Direction: "ingress" }]);
    },
    RevokeSecurityGroup(form) {
      const { Policy, Priority, SecurityGroupId } = form;
      rules.set(
        SecurityGroupId,
        (rules.get(groupOf(SecurityGroupId).SecurityGroupId) ?? []).filter(
          (rule) =>
            !isSameRule(form)(rule) ||
            rule.Priority !== Priority ||
            rule.Policy.toLowerCase() !== Policy,
        ),
      );
    },
  };

  // KVStore --------------------------------------------------------------------------------
  const cacheOf = (id) =>
    settled(caches, id, "InvalidInstanceId.NotFound", "IncorrectDBInstanceState");
  const strong = (password) =>
    /^[A-Za-z0-9!@#$%^&*()_+=-]{8,32}$/.test(password ?? "") ||
    refuse(400, "InvalidPassword.Malformed");
  const kvstore = {
    CreateInstance: ({ Token, ...form }) =>
      once(Token, () => {
        strong(form.Password);
        if (form.NetworkType !== "VPC") refuse(400, "InvalidNetworkType.Format");
        if (form.InstanceType !== "Redis") refuse(400, "InvalidInstanceType.Format");
        if (switchOf(form.VSwitchId).VpcId !== form.VpcId)
          refuse(400, "VSwithNotBelongToNotVpcFault");
        const InstanceId = "r-" + next("cache");
        const row = {
          InstanceId,
          InstanceName: form.InstanceName ?? "",
          InstanceStatus: "Normal",
          ConnectionDomain: InstanceId + ".redis.rds.aliyuncs.com",
          Port: Number(form.Port ?? 6379),
          VpcId: form.VpcId,
          VSwitchId: form.VSwitchId,
          ZoneId: form.ZoneId,
          SecondaryZoneId: form.SecondaryZoneId ?? "",
          Engine: "Redis",
          EngineVersion: form.EngineVersion ?? "5.0",
          NodeType: form.NodeType,
          InstanceClass: form.InstanceClass,
          RealInstanceClass: form.InstanceClass,
          ShardCount: Number(form.ShardCount ?? 1),
          ChargeType: form.ChargeType ?? "PostPaid",
          IsOrderCompleted: true,
          InstanceReleaseProtection: false,
          Tags: tagsOf(form),
          passwords: { [InstanceId]: form.Password },
          securityIps: { default: "127.0.0.1" },
          ssl: "Disable",
        };
        caches.set(InstanceId, row);
        begin(row, "Creating");
        return { InstanceId };
      }),
    DescribeInstances(form) {
      const rows = [...caches.values()].filter(isWithin(["VpcId", "VSwitchId"], form));
      return paged(rows, form, (some) => ({
        Instances: {
          KVStoreInstance: some.map(({ InstanceId, InstanceStatus, Tags, pending }) => ({
            InstanceId,
            InstanceStatus: pending?.state ?? InstanceStatus,
            Tags: { Tag: Tags },
          })),
        },
      }));
    },
    DescribeInstanceAttribute({ InstanceId }) {
      const row = seen(caches, InstanceId) ?? refuse(404, "InvalidInstanceId.NotFound");
      const { passwords: _, securityIps: __, ssl: ___, pending: ____, Tags, ...shown } = row;
      if (row.InstanceStatus === "Creating") shown.ConnectionDomain = "";
      return { Instances: { DBInstanceAttribute: [{ ...shown, Tags: { Tag: Tags } }] } };
    },
    ModifyInstanceAttribute(form) {
      const row = cacheOf(form.InstanceId);
      assign(row, form, ["InstanceName"]);
      if (form.InstanceReleaseProtection !== undefined)
        row.InstanceReleaseProtection = form.InstanceReleaseProtection === "true";
    },
    ModifyInstanceSpec: ({ ClientToken, ...form }) =>
      once(ClientToken, () => {
        const row = cacheOf(form.InstanceId);
        row.InstanceClass = row.RealInstanceClass = form.InstanceClass ?? row.InstanceClass;
        if (form.ShardCount !== undefined) row.ShardCount = Number(form.ShardCount);
        begin(row, "Changing");
      }),
    DescribeSecurityIps: ({ InstanceId }) => ({
      SecurityIpGroups: {
        SecurityIpGroup: Object.entries(cacheOf(InstanceId).securityIps).map(
          ([SecurityIpGroupName, SecurityIpList]) => ({ SecurityIpGroupName, SecurityIpList }),
        ),
      },
    }),
    ModifySecurityIps({ InstanceId, SecurityIps, SecurityIpGroupName = "default", ModifyMode }) {
      const { securityIps } = cacheOf(InstanceId);
      const known = listOf(securityIps[SecurityIpGroupName]);
      const given = SecurityIps.split(",");
      securityIps[SecurityIpGroupName] = (
        ModifyMode === "Append"
          ? [...known, ...given]
          : ModifyMode === "Delete"
            ? known.filter((ip) => !given.includes(ip))
            : given
      ).join();
    },
    DescribeInstanceSSL: ({ InstanceId }) => ({ InstanceId, SSLEnabled: cacheOf(InstanceId).ssl }),
    ModifyInstanceSSL({ InstanceId, SSLEnabled }) {
      const row = cacheOf(InstanceId);
      if (!/^(?:Enable|Disable)$/.test(SSLEnabled)) refuse(400, "InvalidParameters.Format");
      row.ssl = SSLEnabled;
      begin(row, "SSLModifying");
    },
    ResetAccountPassword({ InstanceId, AccountName, AccountPassword }) {
      const { passwords } = cacheOf(InstanceId);
      strong(AccountPassword);
      if (passwords[AccountName] === undefined) refuse(400, "InvalidAccountName.Format");
      passwords[AccountName] = AccountPassword;
    },
    DeleteInstance({ InstanceId }) {
      const row = cacheOf(InstanceId);
      if (row.InstanceReleaseProtection) refuse(403, "InstanceReleaseProtection");
      if (row.ChargeType === "PrePaid") refuse(403, "InvalidChargeType.Format");
      remove(caches, InstanceId, "Released");
    },
  };

  // Alibaba Cloud DNS ----------------------------------------------------------------------
  const addDomain = (DomainName, hidden = 0) => {
    const DnsServers = { DnsServer: ["dns1.hichina.com", "dns2.hichina.com"] };
    const row = { DomainId: "domain-" + next("domain"), DomainName, DnsServers };
    domains.set(DomainName, { ...row, hidden });
    return row;
  };
  for (const name of ["app", "example.app"]) addDomain(name);
  const domainOf = (name) => {
    const row = domains.get(name);
    if (row?.hidden > 0) row.hidden--;
    else if (row) return row;
    return refuse(400, "InvalidDomainName.NoExist");
  };
  const recordOf = (id) => dns.get(id) ?? refuse(400, "DomainRecordNotBelongToUser");
  const SETTINGS = ["RR", "Type", "Value", "TTL", "Line", "Priority"];
  const checkRecord = (record) => {
    const { DomainName } = record;
    for (const other of dns.values())
      if (other.DomainName === DomainName && SETTINGS.every((name) => other[name] === record[name]))
        refuse(400, "DomainRecordDuplicate");
  };
  const alidns = {
    DescribeDomains: (form) =>
      paged([...domains.values()], form, (Domain) => ({ Domains: { Domain } })),
    DescribeDomainInfo: ({ DomainName }) => domainOf(DomainName),
    AddDomain({ DomainName }) {
      if (domains.has(DomainName)) refuse(400, "InvalidDomainName.Duplicate");
      return addDomain(DomainName, settings.hiddenReads);
    },
    DeleteDomain({ DomainName }) {
      domainOf(DomainName);
      for (const [id, record] of dns) if (record.DomainName === DomainName) dns.delete(id);
      domains.delete(DomainName);
    },
    DescribeDomainRecords(form) {
      domainOf(form.DomainName);
      const exact = form.SearchMode === "COMBINATION";
      const fits = (wanted, value) =>
        wanted === undefined || (exact ? wanted === value : value.includes(wanted));
      const rows = [...dns.values()].filter(
        (row) =>
          row.DomainName === form.DomainName &&
          fits(form.RRKeyWord, row.RR) &&
          fits(form.ValueKeyWord, row.Value) &&
          isWithin(["Type", "Line", "Status"], form)({ Status: "ENABLE", ...row }),
      );
      return paged(rows, { PageSize: "20", ...form }, (Record) => ({ DomainRecords: { Record } }));
    },
    DescribeDomainRecordInfo: ({ RecordId }) => recordOf(RecordId),
    AddDomainRecord(form) {
      domainOf(form.DomainName);
      checkRecord(form);
      const RecordId = String(next("record"));
      dns.set(RecordId, { ...form, RecordId });
      return { RecordId };
    },
    UpdateDomainRecord(form) {
      const row = recordOf(form.RecordId);
      checkRecord({ ...form, DomainName: row.DomainName });
      assign(row, form, SETTINGS);
      return { RecordId: form.RecordId };
    },
    DeleteDomainRecord({ RecordId }) {
      recordOf(RecordId);
      dns.delete(RecordId);
      return { RecordId };
    },
  };
  const services = { vpc, ecs, kvstore, alidns };
  for (const table of Object.values(services))
    for (const [action, run] of Object.entries(table))
      table[action] = (form) => {
        operation = action;
        return run(form);
      };
  return { net, rules, caches, domains, dns, tables: services };
}
