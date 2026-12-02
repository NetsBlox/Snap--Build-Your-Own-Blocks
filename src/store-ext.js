/* global SnapSerializer, MessageType, MessageFrame, HintInputSlotMorph,
   InputSlotMorph, NNWorkspace, NeuralNetwork, NNNodeDefinition, Context,
   nnMessage
   */
NetsBloxSerializer.prototype = new SnapSerializer();
NetsBloxSerializer.prototype.constructor = NetsBloxSerializer;
NetsBloxSerializer.uber = SnapSerializer.prototype;

SnapSerializer.prototype.isSavingHistory = true;

NetsBloxSerializer.prototype.appName = 'NetsBlox';
NetsBloxSerializer.prototype.version = '2.10.0';
NetsBloxSerializer.prototype.app = NetsBloxSerializer.prototype.appName + ' ' +
    NetsBloxSerializer.prototype.version + ', http://netsblox.org';

function NetsBloxSerializer() {
    this.init();
}

NetsBloxSerializer.prototype.loadMessageType = function (stage, model) {
    var name = model.childNamed('name').contents,
        fields = model.childNamed('fields')
            .children
            .map(function(child) {
                return child.contents;
            });

    stage.addMessageType({
        name: name,
        fields: fields
    });
};

NetsBloxSerializer.prototype.loadCustomBlock = function (element, isGlobal) {
    if (element.attributes.category === 'services') {
        element.attributes.category = 'network';
    }
    return NetsBloxSerializer.uber.loadCustomBlock.call(this, element, isGlobal);
};

SnapSerializer.prototype.getInitialStageSpriteIds = function (model) {
    var stageId = model.childNamed('stage').attributes.collabId,
        firstSpriteId = stageId.split('_').slice(0, 2).join('_');

    return [stageId, firstSpriteId];
};

MessageFrame.prototype.toXML = function (serializer) {
    var myself = this,
        msgTypes = this.names().map(function(name) {
            return myself.getMsgType(name);
        });

    return msgTypes.map(function(type) {
        return serializer.format(
            '<messageType>%</messageType>',
            serializer.store(type)
        );
    }).join('');
};

MessageType.prototype.toXML = function (serializer) {
    var fields = this.fields.map(function(field) {
        return serializer.format(
            '<field>%</field>',
            serializer.escape(field)
        );
    }).join('');

    return serializer.format(
        '<name>%</name>' +
        '<fields>%</fields>',
        serializer.escape(this.name),
        fields
    );
};

HintInputSlotMorph.prototype.toXML = function(serializer) {
    if (this.empty) {
        return serializer.format('<l>$</l>', '');
    }
    return InputSlotMorph.prototype.toXML.call(this, serializer);
};

// Neural networks /////////////////////////////////////////////////////
//
// <neuralNetworks>
//   <nodeDefinitions><block-definition .../>...</nodeDefinitions>
//   <network name="XOR" nextId="9">
//     <node id="1" type="input" index="1" x="40" y="80"/>
//     <node id="4" type="custom" def="Leaky ReLU" x="200" y="80">
//       <weights name="w" shape="2,2">0.5,-0.25,0.125,1</weights>
//     </node>
//     <edge id="8" from="1" to="4" weight="0.4213378906"/>
//   </network>
// </neuralNetworks>

NNWorkspace.prototype.toXML = function (serializer) {
    if (this.isPristine()) {  // nothing to save
        return '';
    }
    return serializer.format(
        '<neuralNetworks><nodeDefinitions>%</nodeDefinitions>%</neuralNetworks>',
        this.definitions.map(function (definition) {
            // like any custom block, so that node scripts round-trip
            return definition.definition.toXML(serializer);
        }).join(''),
        this.networks.map(function (network) {
            return network.toXML(serializer);
        }).join('')
    );
};

NeuralNetwork.prototype.toXML = function (serializer) {
    var nodes = Array.from(this.nodes.values()).map(function (node) {
            return serializer.format(
                '<node id="@" type="@"%%% x="@" y="@">%</node>',
                node.id,
                node.type,
                node.isIndexed() ?
                    serializer.format(' index="@"', node.index) : '',
                node.definition ?
                    serializer.format(' def="@"', node.definition.name) : '',
                node.stack !== null ?
                    serializer.format(' stack="@"', node.stack) : '',
                node.position.x,
                node.position.y,
                // the weights inside the node, row by row
                Array.from(node.weights.values()).map(function (weights) {
                    return serializer.format(
                        '<weights name="@" shape="@">%</weights>',
                        weights.name,
                        weights.shape.join(','),
                        weights.values().map(String).join(',')
                    );
                }).join('')
            );
        }),
        // in weight order; weights keep their full precision, gradients
        // are not saved
        edges = Array.from(this.edges.values()).map(function (edge) {
            return serializer.format(
                '<edge id="@" from="@" to="@" weight="@"%/>',
                edge.id,
                edge.from,
                edge.to,
                String(edge.weight),
                edge.fixed ? ' fixed="true"' : ''  // not trained
            );
        });

    return serializer.format(
        '<network name="@" nextId="@">%%</network>',
        this.name,
        this.nextId,
        nodes.join(''),
        edges.join('')
    );
};

NetsBloxSerializer.prototype.loadNeuralNetworks = function (stage, model) {
    var myself = this,
        workspace = stage.nnWorkspace,
        definitions = model.childNamed('nodeDefinitions');

    workspace.networks = [];
    workspace.definitions = [];

    if (definitions) {
        definitions.childrenNamed('block-definition').forEach(function (child) {
            workspace.definitions.push(
                myself.loadNNNodeDefinition(child, stage)
            );
        });
    }

    model.childrenNamed('network').forEach(function (child) {
        var network = new NeuralNetwork(
            workspace.uniqueName(
                child.attributes.name || 'Neural Network',
                workspace.networkNames()
            )
        );

        child.childrenNamed('node').forEach(function (node) {
            var attrs = node.attributes;
            if (!network.restoreNode(
                +attrs.id,
                attrs.type,
                +attrs.index || null,
                {x: +attrs.x || 0, y: +attrs.y || 0},
                attrs.type === 'custom' ?
                    workspace.getDefinition(attrs.def) : null,
                +attrs.stack || null
            )) {
                return;
            }
            node.childrenNamed('weights').forEach(function (weights) {
                var shape = weights.attributes.shape,
                    numbers = function (text) {
                        return text ? text.split(',').map(Number) : [];
                    };
                network.restoreNodeWeights(
                    +attrs.id,
                    weights.attributes.name,
                    numbers(shape),
                    numbers(weights.contents)
                );
            });
        });
        child.childrenNamed('edge').forEach(function (edge) {
            var attrs = edge.attributes;
            network.restoreEdge(
                +attrs.id,
                +attrs.from,
                +attrs.to,
                +attrs.weight,
                attrs.fixed === 'true'
            );
        });
        network.nextId = Math.max(network.nextId, +child.attributes.nextId || 1);
        network.dissolveLoneStacks();  // (if a node could not be loaded)
        workspace.networks.push(network);
    });

    if (workspace.networks.length === 0) {
        workspace.addNetwork();
    }
    workspace.version += 1;
};

NetsBloxSerializer.prototype.loadNNNodeDefinition = function (element, stage) {
    // the script of a custom node, read like a global custom block
    var definition = this.loadCustomBlock(element, true),
        script = element.childNamed('script'),
        scripts = element.childNamed('scripts');

    definition.receiver = stage;
    if (script) {
        definition.body = new Context(
            null,
            this.loadScript(script, stage),
            null,
            stage
        );
        definition.body.inputs = definition.names.slice(0);
    }
    if (scripts) {
        definition.scripts = this.loadScriptsArray(scripts, stage);
    }
    delete definition.names;

    return new NNNodeDefinition(
        NNNodeDefinition.nameFromSpec(definition.spec),
        definition
    );
};

NetsBloxSerializer.prototype.nnNodeDefinitionXML = function (name, script) {
    // a new custom node type with the given script (as XML), by default
    // "report (sum (inputs))" so that it starts out as a plain neuron
    return '<block-definition s="' +
        this.escape(NNNodeDefinition.specFor(name)) +
        '" type="reporter" category="nn">' +
        '<inputs><input type="%l"></input></inputs>' +
        (script || NNNodeDefinition.SCRIPTS.sum) +
        '</block-definition>';
};

NetsBloxSerializer.prototype.newNNNodeDefinition = function (name, stage, script) {
    this.project = this.project && this.project.stage ? this.project : {stage: stage};
    return this.loadNNNodeDefinition(
        this.parse(this.nnNodeDefinitionXML(name, script)),
        stage
    );
};

// Compiling ////////////////////////////////////////////////////////////
//
// A network as a custom reporter block which does without the network:
// it takes the list of inputs and reports the list of outputs, like the
// "run network" block. Its script holds the weights as they are now in a
// script variable and computes each node in turn, so the block can be
// exported and used in other projects. The answer is the XML of a blocks
// library with that one block.

NeuralNetwork.prototype.toBlockXML = function (serializer, blockName) {
    var network = this,
        esc = function (text) {
            return serializer.escape(String(text));
        },
        l = function (value) {
            return '<l>' + esc(value) + '</l>';
        },
        getVar = function (name) {
            return '<block var="' + esc(name) + '"/>';
        },
        list = function (items) {
            return '<block s="reportNewList"><list>' + items.join('') +
                '</list></block>';
        },
        setVar = function (name, value) {
            return '<block s="doSetVar">' + l(name) + value + '</block>';
        },
        // a number, or nested arrays of them, as it is written in a script
        literal = function (value) {
            return value instanceof Array ? list(value.map(literal)) : l(value);
        },
        // flat values as nested arrays of the given shape, row by row
        shaped = function (values, shape) {
            var rows = [], size, i;
            if (!shape.length) {
                return values[0];
            }
            size = values.length / shape[0];
            for (i = 0; i < shape[0]; i += 1) {
                rows.push(shaped(
                    values.slice(i * size, (i + 1) * size),
                    shape.slice(1)
                ));
            }
            return rows;
        },
        plan = this.plan(),
        positions = new Map(this.trainedEdges().map(function (edge, i) {
            return [edge.id, i + 1];
        })),
        names = new Map(),  // nodeId -> the script variable with its value
        taken = ['inputs', 'weights'],
        statements = [];

    plan.order.forEach(function (node) {
        var name = node.label(), count = 1;
        if (node.type === 'input') {
            return;
        }
        while (taken.includes(name)) {
            count += 1;
            name = node.label() + ' (' + count + ')';
        }
        taken.push(name);
        names.set(node.id, name);
    });

    function valueOf(nodeId) {
        var node = network.nodes.get(nodeId);
        return node.type === 'input' ?
            '<block s="reportListItem">' + l(node.index) + getVar('inputs') +
                '</block>'
            : getVar(names.get(nodeId));
    }

    // the script of a custom node with its own weights written out
    function scriptOf(node) {
        var model = serializer.parse(node.definition.definition.toXML(serializer)),
            script = model.childNamed('script');

        serializer.flush();
        if (!script) {
            throw new Error(nnMessage(
                'Node "%1" has no script', node.label()
            ));
        }
        script.allChildren().filter(function (element) {
            return element.tag === 'block' &&
                element.attributes.s === 'doDeclareNNNodeWeights';
        }).forEach(function (block) {
            var name = block.children[0].contents,
                weights = node.weights.get(name),
                siblings = block.parent.children,
                replacement;

            if (!weights) {
                throw new Error(nnMessage(
                    'Node "%1" has not made its weights "%2" yet.\n' +
                        'Run the network once before compiling it.',
                    node.label(),
                    name
                ));
            }
            replacement = serializer.parse(
                '<script><block s="doDeclareVariables"><list>' + l(name) +
                '</list></block>' +
                setVar(name, literal(shaped(weights.values(), weights.shape))) +
                '</script>'
            ).children;
            replacement.forEach(function (each) {
                each.parent = block.parent;
            });
            siblings.splice.apply(
                siblings,
                [siblings.indexOf(block), 1].concat(replacement)
            );
        });
        return script.toString();
    }

    plan.order.forEach(function (node) {
        var weighted, sum, value;

        if (node.type === 'input') {
            return;
        }
        // each incoming value times its weight
        weighted = list(plan.incoming.get(node.id).map(function (edge) {
            return '<block s="reportVariadicProduct"><list>' +
                valueOf(edge.from) +
                (edge.fixed ? l(edge.weight)
                    : '<block s="reportListItem">' + l(positions.get(edge.id)) +
                        getVar('weights') + '</block>') +
                '</list></block>';
        }));
        sum = '<block s="reportVariadicSum">' + weighted + '</block>';

        switch (node.type) {
        case 'relu':
            value = '<block s="reportVariadicMax"><list>' + sum + l(0) +
                '</list></block>';
            break;
        case 'sigmoid':
            value = '<block s="reportQuotient">' + l(1) +
                '<block s="reportVariadicSum"><list>' + l(1) +
                    '<block s="reportMonadic"><l><option>e^</option></l>' +
                        '<block s="reportMonadic"><l><option>neg</option></l>' +
                            sum +
                        '</block>' +
                    '</block>' +
                '</list></block></block>';
            break;
        case 'custom':  // call its script with the weighted inputs
            value = '<block s="evaluate"><block s="reifyScript">' +
                scriptOf(node) + '<list>' + l('inputs') + '</list></block>' +
                '<list>' + weighted + '</list></block>';
            break;
        default:  // sum and output nodes
            value = sum;
        }
        statements.push(setVar(names.get(node.id), value));
    });

    return '<blocks app="' + esc(serializer.app) + '" version="' +
        esc(serializer.version) + '">' +
        '<block-definition s="' + esc(blockName.replace(/%/g, '')) +
        ' %\'inputs\'" type="reporter" category="other">' +
        '<inputs><input type="%l"></input></inputs><script>' +
        '<block s="doDeclareVariables"><list>' +
            ['weights'].concat(Array.from(names.values())).map(l).join('') +
        '</list></block>' +
        setVar('weights', literal(this.trainedEdges().map(function (edge) {
            return edge.weight;
        }))) +
        statements.join('') +
        '<block s="doReport">' + list(this.outputNodes().map(function (node) {
            return getVar(names.get(node.id));
        })) + '</block>' +
        '</script></block-definition></blocks>';
};
