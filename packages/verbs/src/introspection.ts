import { PROVIDER_INTERFACE } from "./constants.ts";

/** The introspection data a provider returns. */
export const INTROSPECTION_XML = `<!DOCTYPE node PUBLIC "-//freedesktop//DTD D-BUS Object Introspection 1.0//EN" "http://www.freedesktop.org/standards/dbus/1.0/introspect.dtd">
<node>
  <interface name="org.freedesktop.DBus.Introspectable">
    <method name="Introspect">
      <arg type="s" name="xml_data" direction="out"/>
    </method>
  </interface>
  <interface name="org.freedesktop.DBus.Peer">
    <method name="Ping"/>
    <method name="GetMachineId">
      <arg type="s" name="machine_uuid" direction="out"/>
    </method>
  </interface>
  <interface name="org.freedesktop.DBus.Properties">
    <method name="Get">
      <arg type="s" name="interface_name" direction="in"/>
      <arg type="s" name="property_name" direction="in"/>
      <arg type="v" name="value" direction="out"/>
    </method>
    <method name="GetAll">
      <arg type="s" name="interface_name" direction="in"/>
      <arg type="a{sv}" name="properties" direction="out"/>
    </method>
    <method name="Set">
      <arg type="s" name="interface_name" direction="in"/>
      <arg type="s" name="property_name" direction="in"/>
      <arg type="v" name="value" direction="in"/>
    </method>
    <signal name="PropertiesChanged">
      <arg type="s" name="interface_name"/>
      <arg type="a{sv}" name="changed_properties"/>
      <arg type="as" name="invalidated_properties"/>
    </signal>
  </interface>
  <interface name="${PROVIDER_INTERFACE}">
    <method name="ListActions">
      <arg type="a{sv}" name="options" direction="in"/>
      <arg type="s" name="actions" direction="out"/>
    </method>
    <method name="Invoke">
      <arg type="s" name="call_id" direction="in"/>
      <arg type="s" name="action" direction="in"/>
      <arg type="s" name="arguments" direction="in"/>
      <arg type="a{sv}" name="context" direction="in"/>
      <arg type="s" name="result" direction="out"/>
    </method>
    <property name="version" type="u" access="read"/>
  </interface>
</node>
`;
