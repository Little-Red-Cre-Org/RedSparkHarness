# Conversation

English | [中文](conversation.zh.md)

The [Native application](../../Programs/Web/client/native-application/README.md) owns Conversation, including the selected Session, composer, and transcript. The [Web Client architecture](web-client.md) places these views between the Host's Session authority and React.

## History and live output

The [Native Session Client](../../Programs/Web/client/native-session/README.md) reads durable events in bounded pages. The application projects loaded records into the transcript and follows an admitted turn for interim assistant output. Durable assistant records replace the interim display as they arrive. Reopening a Session reconstructs the transcript from its history.

## Presentation ownership

[Shared Conversation types](../../Programs/Web/client/ui-conversation/README.md) describe rendered records, tool results, and request inspection. The [Trajectory view](../../Programs/Web/client/ui-trajectory/README.md) renders its own projection over the loaded events. Tool cards derive from recorded calls, results, and result metadata. See [Adding a tool](../cookbook/adding-a-tool.md) for the Native tool and presentation workflow.

The [Session event reference](session.md) defines durable inputs. Application state such as drafts and selected views belongs to the Client.
