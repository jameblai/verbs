use super::interface::VerbsInterface;
use std::collections::HashMap;
use zbus::message::Header;
use zbus::object_server::{DispatchResult2, Interface, SignalEmitter};
use zbus::zvariant::{OwnedValue, Value};
use zbus::{Connection, Message, ObjectServer, fdo};

/// Exports [`VerbsInterface`] with corrected introspection.
///
/// `RequestConnection`, `Invoke` and `Cancel` return a
/// `ResponseDispatchNotifier` so that `Finished` is only sent after the
/// method reply (spec Section 9.1). The `interface` macro lists that return
/// value as an output argument with an empty signature; this wrapper drops
/// it, so the introspection data matches spec/dbus/nz.blair.Verbs1.xml.
pub(super) struct ExportedVerbs(pub(super) VerbsInterface);

#[async_trait::async_trait]
impl Interface for ExportedVerbs {
    fn name() -> zbus::names::InterfaceName<'static> {
        <VerbsInterface as Interface>::name()
    }

    async fn get(
        &self,
        property_name: &str,
        server: &ObjectServer,
        connection: &Connection,
        header: Option<&Header<'_>>,
        emitter: &SignalEmitter<'_>,
    ) -> Option<fdo::Result<OwnedValue>> {
        self.0
            .get(property_name, server, connection, header, emitter)
            .await
    }

    async fn get_all(
        &self,
        server: &ObjectServer,
        connection: &Connection,
        header: Option<&Header<'_>>,
        emitter: &SignalEmitter<'_>,
    ) -> fdo::Result<HashMap<String, OwnedValue>> {
        self.0.get_all(server, connection, header, emitter).await
    }

    fn set<'call>(
        &'call self,
        property_name: &'call str,
        value: &'call Value<'_>,
        server: &'call ObjectServer,
        connection: &'call Connection,
        header: Option<&'call Header<'_>>,
        emitter: &'call SignalEmitter<'_>,
    ) -> DispatchResult2<'call> {
        self.0
            .set(property_name, value, server, connection, header, emitter)
    }

    async fn set_mut(
        &mut self,
        property_name: &str,
        value: &Value<'_>,
        server: &ObjectServer,
        connection: &Connection,
        header: Option<&Header<'_>>,
        emitter: &SignalEmitter<'_>,
    ) -> Option<fdo::Result<()>> {
        self.0
            .set_mut(property_name, value, server, connection, header, emitter)
            .await
    }

    fn call<'call>(
        &'call self,
        server: &'call ObjectServer,
        connection: &'call Connection,
        msg: &'call Message,
        name: zbus::names::MemberName<'call>,
    ) -> DispatchResult2<'call> {
        self.0.call(server, connection, msg, name)
    }

    fn call_mut<'call>(
        &'call mut self,
        server: &'call ObjectServer,
        connection: &'call Connection,
        msg: &'call Message,
        name: zbus::names::MemberName<'call>,
    ) -> DispatchResult2<'call> {
        self.0.call_mut(server, connection, msg, name)
    }

    fn introspect_to_writer(&self, writer: &mut dyn std::fmt::Write, level: usize) {
        let mut xml = String::new();
        self.0.introspect_to_writer(&mut xml, level);
        for line in xml.split_inclusive('\n') {
            if line.trim() != r#"<arg type="" direction="out"/>"# {
                let _ = writer.write_str(line);
            }
        }
    }
}
